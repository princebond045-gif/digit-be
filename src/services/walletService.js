const User = require('../models/User');
const Transaction = require('../models/Transaction');
const ApiError = require('../utils/ApiError');
const { TRANSACTION_TYPES } = require('../constants');
const { round2 } = require('../utils/money');
const { emitWalletUpdate } = require('./socketService');

const buildTransactionPayload = ({
  userId,
  type,
  source,
  amount,
  description,
  referenceId = null,
  referenceType = '',
  relatedUserId = null,
  idempotencyKey = null,
  createdBy = 'system',
  adminId = null,
  metadata = {}
}) => ({
  userId,
  type,
  source,
  status: 'pending',
  amount: round2(amount),
  balanceBefore: 0,
  balanceAfter: 0,
  description,
  referenceId,
  referenceType,
  relatedUserId,
  idempotencyKey: idempotencyKey || undefined,
  createdBy,
  adminId,
  metadata
});

const findExistingTransaction = async (idempotencyKey) => {
  if (!idempotencyKey) return null;
  return Transaction.findOne({ idempotencyKey });
};

// A failed row did not move coins. Remove it so a retry with the same
// idempotency key can actually execute instead of returning the old failure.
const clearFailedTransaction = async (existing) => {
  if (existing?.status === 'failed') {
    await Transaction.deleteOne({ _id: existing._id });
    return null;
  }
  return existing;
};

const creditUser = async ({
  userId,
  amount,
  type,
  source = 'adjustment',
  description,
  referenceId = null,
  referenceType = '',
  relatedUserId = null,
  idempotencyKey = null,
  createdBy = 'system',
  adminId = null,
  metadata = {}
}) => {
  const creditAmount = round2(amount);
  if (!Number.isFinite(creditAmount) || creditAmount <= 0) {
    throw new ApiError(400, 'Credit amount must be greater than zero');
  }

  const existing = await clearFailedTransaction(await findExistingTransaction(idempotencyKey));
  if (existing) {
    const currentUser = await User.findById(userId);
    return { user: currentUser, transaction: existing, idempotent: true };
  }

  let transaction;
  try {
    transaction = await Transaction.create(
      buildTransactionPayload({
        userId,
        type,
        source,
        amount: creditAmount,
        description,
        referenceId,
        referenceType,
        relatedUserId,
        idempotencyKey,
        createdBy,
        adminId,
        metadata
      })
    );
  } catch (err) {
    if (err?.code === 11000 && idempotencyKey) {
      const duplicate = await Transaction.findOne({ idempotencyKey });
      const currentUser = await User.findById(userId);
      return { user: currentUser, transaction: duplicate, idempotent: true };
    }
    throw err;
  }

  const user = await User.findByIdAndUpdate(
    userId,
    { $inc: { walletBalance: creditAmount } },
    { new: true }
  );

  if (!user) {
    transaction.status = 'failed';
    await transaction.save();
    throw new ApiError(404, 'User not found for wallet credit');
  }

  const balanceAfter = round2(user.walletBalance);
  const balanceBefore = round2(balanceAfter - creditAmount);

  transaction.status = 'posted';
  transaction.balanceBefore = balanceBefore;
  transaction.balanceAfter = balanceAfter;
  await transaction.save();

  emitWalletUpdate(user._id, balanceAfter, transaction);

  return { user, transaction, idempotent: false };
};

const debitUser = async ({
  userId,
  amount,
  type,
  source = 'adjustment',
  description,
  referenceId = null,
  referenceType = '',
  relatedUserId = null,
  idempotencyKey = null,
  createdBy = 'system',
  adminId = null,
  metadata = {}
}) => {
  const debitAmount = round2(amount);
  if (!Number.isFinite(debitAmount) || debitAmount <= 0) {
    throw new ApiError(400, 'Debit amount must be greater than zero');
  }

  const existing = await clearFailedTransaction(await findExistingTransaction(idempotencyKey));
  if (existing) {
    const currentUser = await User.findById(userId);
    return { user: currentUser, transaction: existing, idempotent: true };
  }

  let transaction;
  try {
    transaction = await Transaction.create(
      buildTransactionPayload({
        userId,
        type,
        source,
        amount: -debitAmount,
        description,
        referenceId,
        referenceType,
        relatedUserId,
        idempotencyKey,
        createdBy,
        adminId,
        metadata
      })
    );
  } catch (err) {
    if (err?.code === 11000 && idempotencyKey) {
      const duplicate = await Transaction.findOne({ idempotencyKey });
      const currentUser = await User.findById(userId);
      return { user: currentUser, transaction: duplicate, idempotent: true };
    }
    throw err;
  }

  const user = await User.findOneAndUpdate(
    { _id: userId, walletBalance: { $gte: debitAmount } },
    { $inc: { walletBalance: -debitAmount } },
    { new: true }
  );

  if (!user) {
    transaction.status = 'failed';
    await transaction.save();
    throw new ApiError(400, 'Insufficient wallet balance for this operation');
  }

  const balanceAfter = round2(user.walletBalance);
  const balanceBefore = round2(balanceAfter + debitAmount);

  transaction.status = 'posted';
  transaction.balanceBefore = balanceBefore;
  transaction.balanceAfter = balanceAfter;
  await transaction.save();

  emitWalletUpdate(user._id, balanceAfter, transaction);

  return { user, transaction, idempotent: false };
};

const WAGER_FUNDED_TYPES = new Set([
  TRANSACTION_TYPES.QFIX_TOPUP,
  TRANSACTION_TYPES.MANUAL_TOPUP,
  TRANSACTION_TYPES.RAZORPAY_TOPUP,
  TRANSACTION_TYPES.REFERRAL_COMMISSION,
  TRANSACTION_TYPES.ADMIN_RECHARGE
]);

const WAGER_REVERSAL_TYPES = new Set([
  TRANSACTION_TYPES.REFERRAL_COMMISSION_REVERSAL,
  TRANSACTION_TYPES.REFUND,
  TRANSACTION_TYPES.ADMIN_DEDUCT
]);

const WAGER_BET_TYPES = new Set([
  TRANSACTION_TYPES.BET_PLACED,
  TRANSACTION_TYPES.CRASH_BET,
  TRANSACTION_TYPES.ROULETTE_BET,
  TRANSACTION_TYPES.COLOR_BET
]);

/**
 * Pure chronological calculation of remaining 1x wagering lock on deposits/commissions.
 * Prevents unplayed deposits or referral commissions from being withdrawn immediately.
 */
const calculateWageringFromLedger = (transactions = [], currentWalletBalance = 0) => {
  let remainingWager = 0;

  for (const tx of transactions) {
    const absAmount = round2(Math.abs(Number(tx?.amount) || 0));
    if (absAmount <= 0) continue;

    if (WAGER_FUNDED_TYPES.has(tx.type) && Number(tx.amount) > 0) {
      remainingWager = round2(remainingWager + absAmount);
    } else if (WAGER_REVERSAL_TYPES.has(tx.type) || WAGER_BET_TYPES.has(tx.type)) {
      remainingWager = round2(Math.max(0, remainingWager - absAmount));
    }
  }

  const safeBalance = round2(Math.max(0, Number(currentWalletBalance) || 0));
  const unwageredCoins = round2(Math.min(safeBalance, remainingWager));
  const withdrawableBalance = round2(Math.max(0, safeBalance - unwageredCoins));

  return { unwageredCoins, withdrawableBalance };
};

const getWageringStatus = async (userId, currentWalletBalance = 0) => {
  const relevantTypes = [
    ...WAGER_FUNDED_TYPES,
    ...WAGER_REVERSAL_TYPES,
    ...WAGER_BET_TYPES
  ];

  const transactions = await Transaction.find({
    userId,
    status: { $in: ['posted', null] },
    type: { $in: relevantTypes }
  })
    .select('type amount createdAt')
    .sort({ createdAt: 1, _id: 1 })
    .lean();

  return calculateWageringFromLedger(transactions, currentWalletBalance);
};

module.exports = {
  creditUser,
  debitUser,
  round2,
  calculateWageringFromLedger,
  getWageringStatus
};
