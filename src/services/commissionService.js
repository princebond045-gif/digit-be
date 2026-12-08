const User = require('../models/User');
const PaymentOrder = require('../models/PaymentOrder');
const ReferralCommission = require('../models/ReferralCommission');
const Transaction = require('../models/Transaction');
const ApiError = require('../utils/ApiError');
const { round2 } = require('../utils/money');
const {
  TRANSACTION_TYPES,
  REFERRAL_COMMISSION_STATUS
} = require('../constants');
const { getPolicy } = require('./policyService');
const { creditUser, debitUser } = require('./walletService');
const { logAdminAction } = require('./auditService');
const { emitReferralCommission, emitAdminAlert } = require('./socketService');

const buildIdempotencyKey = (orderId, beneficiaryId, level) =>
  `recharge:${orderId}:${beneficiaryId}:${level}`;

const getIneligibilityReason = (beneficiary) => {
  if (!beneficiary) return 'Beneficiary account not found';
  if (!beneficiary.isActive) return 'Beneficiary account is inactive. Commission was not credited.';
  if (beneficiary.commissionEligible === false) {
    return 'Beneficiary is not eligible for referral commission.';
  }
  if (beneficiary.riskStatus === 'blocked') {
    return 'Beneficiary account is blocked for referral commission.';
  }
  return '';
};

const createCommissionRow = async (payload) => {
  try {
    return await ReferralCommission.create(payload);
  } catch (err) {
    if (err?.code === 11000) {
      return ReferralCommission.findOne({ idempotencyKey: payload.idempotencyKey });
    }
    throw err;
  }
};

const countExistingCommission = (row, summary) => {
  if (!row) return false;
  if (row.status === REFERRAL_COMMISSION_STATUS.PROCESSING) return false;

  summary.details.push({
    level: row.level,
    beneficiaryId: row.beneficiaryId,
    status: row.status,
    commissionCoins: row.commissionCoins,
    reason: row.reason
  });

  if (row.status === REFERRAL_COMMISSION_STATUS.CREDITED) {
    summary.credited += 1;
    summary.totalCoins = round2(summary.totalCoins + row.commissionCoins);
    return true;
  }
  if (row.status === REFERRAL_COMMISSION_STATUS.INELIGIBLE) {
    summary.ineligible += 1;
    return true;
  }
  if (row.status === REFERRAL_COMMISSION_STATUS.FAILED) {
    summary.failed += 1;
    return true;
  }
  if (row.status === REFERRAL_COMMISSION_STATUS.REVERSED) {
    summary.reversed += 1;
    return true;
  }

  // PROCESSING rows fall through so a retry can finish the credit.
  return false;
};

const settleProcessingCommission = async ({
  row,
  paymentOrder,
  level,
  baseCoins,
  ratePercent,
  summary
}) => {
  try {
    const { user, transaction } = await creditUser({
      userId: row.beneficiaryId,
      amount: row.commissionCoins,
      type: TRANSACTION_TYPES.REFERRAL_COMMISSION,
      source: 'referral_commission',
      description: `Level ${level} referral commission from a recharge of ${baseCoins} coins`,
      referenceId: paymentOrder._id,
      referenceType: 'PaymentOrder',
      relatedUserId: paymentOrder.userId,
      idempotencyKey: `commission:${row._id}`,
      metadata: {
        commissionId: row._id,
        level,
        ratePercent,
        baseCoins,
        paymentOrderId: paymentOrder._id
      }
    });

    row.status = REFERRAL_COMMISSION_STATUS.CREDITED;
    row.ledgerTransactionId = transaction?._id || null;
    row.creditedAt = new Date();
    row.approvedAt = new Date();
    row.reason = '';
    await row.save();

    summary.credited += 1;
    summary.totalCoins = round2(summary.totalCoins + row.commissionCoins);
    summary.details.push({
      level,
      beneficiaryId: row.beneficiaryId,
      status: row.status,
      commissionCoins: row.commissionCoins
    });

    emitReferralCommission(row.beneficiaryId, {
      type: 'commission_credited',
      commissionId: row._id,
      level,
      amount: row.commissionCoins,
      baseCoins,
      status: row.status,
      walletBalance: user?.walletBalance,
      message: `You earned ${row.commissionCoins} coins as L${level} referral commission.`
    });
  } catch (err) {
    row.status = REFERRAL_COMMISSION_STATUS.FAILED;
    row.reason = `Commission credit failed: ${err.message}`;
    await row.save();

    summary.failed += 1;
    summary.details.push({
      level,
      beneficiaryId: row.beneficiaryId,
      status: row.status,
      commissionCoins: row.commissionCoins,
      reason: row.reason
    });

    emitAdminAlert({
      type: 'commission_failed',
      severity: 'error',
      message: `L${level} commission credit failed: ${err.message}`,
      beneficiaryId: row.beneficiaryId,
      paymentOrderId: paymentOrder._id
    });
  }
};

const processRechargeCommissions = async (paymentOrder) => {
  const summary = {
    total: 0,
    credited: 0,
    ineligible: 0,
    failed: 0,
    reversed: 0,
    skipped: 0,
    totalCoins: 0,
    details: []
  };

  if (!paymentOrder) return summary;

  const policy = await getPolicy();
  if (!policy.referral.enabled) {
    return { ...summary, disabled: true };
  }

  const sourceUser = await User.findById(paymentOrder.userId).select(
    'name phone referralAncestors referralCode'
  );
  if (!sourceUser || !sourceUser.referralAncestors?.length) {
    return summary;
  }

  const baseCoins = round2(paymentOrder.commissionBaseCoins || paymentOrder.coins || 0);
  if (baseCoins < policy.referral.minRechargeCoins) {
    return summary;
  }

  const levels = policy.referral.levels;

  for (const ancestor of sourceUser.referralAncestors) {
    const level = Number(ancestor.level);
    const ratePercent = Number(levels[`l${level}`] || 0);
    if (![1, 2, 3].includes(level) || ratePercent <= 0) continue;

    let commissionCoins = round2((baseCoins * ratePercent) / 100);
    if (commissionCoins < policy.referral.minCommissionCoins) {
      summary.skipped += 1;
      continue;
    }
    if (
      policy.referral.maxCommissionPerTxnCoins > 0 &&
      commissionCoins > policy.referral.maxCommissionPerTxnCoins
    ) {
      commissionCoins = round2(policy.referral.maxCommissionPerTxnCoins);
    }

    const idempotencyKey = buildIdempotencyKey(paymentOrder._id, ancestor.userId, level);
    const existing = await ReferralCommission.findOne({ idempotencyKey });
    if (existing) {
      summary.total += 1;
      if (countExistingCommission(existing, summary)) continue;

      await settleProcessingCommission({
        row: existing,
        paymentOrder,
        level,
        baseCoins,
        ratePercent,
        summary
      });
      continue;
    }

    summary.total += 1;

    const beneficiary = await User.findById(ancestor.userId);
    const ineligibilityReason = getIneligibilityReason(beneficiary);

    if (ineligibilityReason) {
      const row = await createCommissionRow({
        beneficiaryId: ancestor.userId,
        sourceUserId: paymentOrder.userId,
        sourceType: 'recharge',
        sourceId: paymentOrder._id,
        paymentOrderId: paymentOrder._id,
        level,
        rate: ratePercent / 100,
        baseCoins,
        commissionCoins,
        status: REFERRAL_COMMISSION_STATUS.INELIGIBLE,
        reason: ineligibilityReason,
        policyVersion: policy.version,
        idempotencyKey,
        metadata: {
          orderId: paymentOrder._id,
          ratePercent,
          sourceUserName: sourceUser.name
        }
      });

      if (!row) {
        summary.skipped += 1;
        continue;
      }

      const handled = countExistingCommission(row, summary);
      if (row.status === REFERRAL_COMMISSION_STATUS.INELIGIBLE) {
        emitAdminAlert({
          type: 'commission_ineligible',
          severity: 'warning',
          message: `L${level} commission of ${commissionCoins} coins was not credited: ${ineligibilityReason}`,
          beneficiaryId: ancestor.userId,
          paymentOrderId: paymentOrder._id
        });
      }
      if (handled) continue;

      await settleProcessingCommission({
        row,
        paymentOrder,
        level,
        baseCoins,
        ratePercent,
        summary
      });
      continue;
    }

    const row = await createCommissionRow({
      beneficiaryId: ancestor.userId,
      sourceUserId: paymentOrder.userId,
      sourceType: 'recharge',
      sourceId: paymentOrder._id,
      paymentOrderId: paymentOrder._id,
      level,
      rate: ratePercent / 100,
      baseCoins,
      commissionCoins,
      status: REFERRAL_COMMISSION_STATUS.PROCESSING,
      policyVersion: policy.version,
      idempotencyKey,
      metadata: {
        orderId: paymentOrder._id,
        ratePercent,
        sourceUserName: sourceUser.name
      }
    });

    if (!row) {
      summary.skipped += 1;
      continue;
    }

    if (countExistingCommission(row, summary)) continue;

    await settleProcessingCommission({
      row,
      paymentOrder,
      level,
      baseCoins,
      ratePercent,
      summary
    });
  }

  return summary;
};

const updateOrderCommissionStatus = async (paymentOrder, summary) => {
  if (!paymentOrder) return null;
  let commissionStatus = 'none';

  if (summary.total > 0) {
    if (
      summary.failed > 0 &&
      summary.credited === 0 &&
      summary.ineligible === 0 &&
      summary.reversed === 0
    ) {
      commissionStatus = 'failed';
    } else if (
      summary.reversed > 0 &&
      summary.credited === 0 &&
      summary.ineligible === 0 &&
      summary.failed === 0
    ) {
      commissionStatus = 'reversed';
    } else if (summary.ineligible > 0 || summary.failed > 0 || summary.reversed > 0) {
      commissionStatus = 'partial';
    } else {
      commissionStatus = 'processed';
    }
  }

  return PaymentOrder.findByIdAndUpdate(
    paymentOrder._id,
    { $set: { commissionStatus } },
    { new: true }
  );
};

const approveCommission = async (commissionId, admin, reason = '', req = null) => {
  const commission = await ReferralCommission.findById(commissionId);
  if (!commission) throw new ApiError(404, 'Commission record not found');

  if (![REFERRAL_COMMISSION_STATUS.INELIGIBLE, REFERRAL_COMMISSION_STATUS.FAILED].includes(commission.status)) {
    throw new ApiError(400, `Commission is already ${commission.status}`);
  }

  const beneficiary = await User.findById(commission.beneficiaryId);
  const ineligibilityReason = getIneligibilityReason(beneficiary);
  if (ineligibilityReason) {
    throw new ApiError(400, ineligibilityReason);
  }

  const before = commission.toObject();

  commission.status = REFERRAL_COMMISSION_STATUS.PROCESSING;
  await commission.save();

  try {
    const { transaction } = await creditUser({
      userId: commission.beneficiaryId,
      amount: commission.commissionCoins,
      type: TRANSACTION_TYPES.REFERRAL_COMMISSION,
      source: 'referral_commission',
      description: `Manual approval of L${commission.level} referral commission`,
      referenceId: commission._id,
      referenceType: 'ReferralCommission',
      relatedUserId: commission.sourceUserId,
      idempotencyKey: `commission:${commission._id}`,
      createdBy: 'admin',
      adminId: admin?._id || null,
      metadata: {
        commissionId: commission._id,
        level: commission.level,
        manualApproval: true
      }
    });

    commission.status = REFERRAL_COMMISSION_STATUS.CREDITED;
    commission.ledgerTransactionId = transaction?._id || null;
    commission.creditedAt = new Date();
    commission.approvedBy = admin?._id || null;
    commission.approvedAt = new Date();
    commission.reason = reason || 'Manually approved by admin';
    await commission.save();

    await logAdminAction({
      admin,
      action: 'COMMISSION_APPROVE',
      entityType: 'ReferralCommission',
      entityId: commission._id,
      before,
      after: commission.toObject(),
      reason: reason || 'Manual commission approval',
      req
    });

    emitReferralCommission(commission.beneficiaryId, {
      type: 'commission_credited',
      commissionId: commission._id,
      level: commission.level,
      amount: commission.commissionCoins,
      status: commission.status,
      message: `Your L${commission.level} referral commission was approved and credited.`
    });

    await refreshOrderCommissionStatus(commission.paymentOrderId);

    return commission;
  } catch (err) {
    commission.status = REFERRAL_COMMISSION_STATUS.FAILED;
    commission.reason = `Manual approval failed: ${err.message}`;
    await commission.save();
    throw err;
  }
};

const reverseCommission = async (commissionId, admin, reason = '', req = null) => {
  const commission = await ReferralCommission.findById(commissionId);
  if (!commission) throw new ApiError(404, 'Commission record not found');
  if (commission.status !== REFERRAL_COMMISSION_STATUS.CREDITED) {
    throw new ApiError(400, `Only credited commissions can be reversed. Current status: ${commission.status}`);
  }

  const beneficiary = await User.findById(commission.beneficiaryId);
  if (!beneficiary) throw new ApiError(404, 'Beneficiary not found');
  if (round2(beneficiary.walletBalance) < round2(commission.commissionCoins)) {
    throw new ApiError(
      400,
      `Beneficiary has insufficient balance to reverse this commission. Available: ${beneficiary.walletBalance}, required: ${commission.commissionCoins}`
    );
  }

  const before = commission.toObject();

  const { transaction } = await debitUser({
    userId: commission.beneficiaryId,
    amount: commission.commissionCoins,
    type: TRANSACTION_TYPES.REFERRAL_COMMISSION_REVERSAL,
    source: 'referral_reversal',
    description: `Reversal of L${commission.level} referral commission`,
    referenceId: commission._id,
    referenceType: 'ReferralCommission',
    relatedUserId: commission.sourceUserId,
    idempotencyKey: `commission-reversal:${commission._id}`,
    createdBy: 'admin',
    adminId: admin?._id || null,
    metadata: {
      commissionId: commission._id,
      level: commission.level,
      reversalReason: reason
    }
  });

  commission.status = REFERRAL_COMMISSION_STATUS.REVERSED;
  commission.reason = reason || 'Reversed by admin';
  commission.metadata = {
    ...(commission.metadata || {}),
    reversalTransactionId: transaction?._id || null
  };
  await commission.save();

  await logAdminAction({
    admin,
    action: 'COMMISSION_REVERSE',
    entityType: 'ReferralCommission',
    entityId: commission._id,
    before,
    after: commission.toObject(),
    reason: reason || 'Commission reversal',
    req
  });

  emitReferralCommission(commission.beneficiaryId, {
    type: 'commission_reversed',
    commissionId: commission._id,
    level: commission.level,
    amount: commission.commissionCoins,
    status: commission.status,
    message: `L${commission.level} referral commission was reversed. Reason: ${commission.reason}`
  });

  await refreshOrderCommissionStatus(commission.paymentOrderId);

  return commission;
};

const reverseForOrder = async (orderId, admin, reason = '', req = null) => {
  const commissions = await ReferralCommission.find({
    paymentOrderId: orderId,
    status: REFERRAL_COMMISSION_STATUS.CREDITED
  });

  if (!commissions.length) {
    return { reversed: 0, skipped: 0 };
  }

  const totalsByBeneficiary = new Map();
  for (const commission of commissions) {
    const key = String(commission.beneficiaryId);
    totalsByBeneficiary.set(key, round2((totalsByBeneficiary.get(key) || 0) + commission.commissionCoins));
  }

  const beneficiaries = await User.find({ _id: { $in: [...totalsByBeneficiary.keys()] } });
  const insufficient = beneficiaries.filter(
    (user) => round2(user.walletBalance) < (totalsByBeneficiary.get(String(user._id)) || 0)
  );
  if (insufficient.length > 0) {
    throw new ApiError(
      400,
      `Cannot refund recharge: ${insufficient.length} beneficiary wallet(s) have insufficient balance for commission clawback. Adjust those wallets first.`
    );
  }

  let reversed = 0;
  let skipped = 0;

  for (const commission of commissions) {
    try {
      await reverseCommission(commission._id, admin, reason || 'Source recharge refunded', req);
      reversed += 1;
    } catch (err) {
      skipped += 1;
    }
  }

  return { reversed, skipped };
};

const getOrderCommissionSummary = async (orderId) => {
  const rows = await ReferralCommission.find({ paymentOrderId: orderId })
    .populate('beneficiaryId', 'name phone walletBalance isActive commissionEligible riskStatus')
    .sort({ level: 1 })
    .lean();

  const summary = {
    total: rows.length,
    credited: 0,
    ineligible: 0,
    failed: 0,
    reversed: 0,
    totalCoins: 0
  };

  for (const row of rows) {
    summary[row.status] = (summary[row.status] || 0) + 1;
    if (row.status === REFERRAL_COMMISSION_STATUS.CREDITED) {
      summary.totalCoins = round2(summary.totalCoins + row.commissionCoins);
    }
  }

  return { rows, summary };
};

const refreshOrderCommissionStatus = async (orderId) => {
  if (!orderId) return null;
  const { summary } = await getOrderCommissionSummary(orderId);
  const order = await PaymentOrder.findById(orderId);
  if (!order) return null;
  return updateOrderCommissionStatus(order, summary);
};

module.exports = {
  processRechargeCommissions,
  updateOrderCommissionStatus,
  approveCommission,
  reverseCommission,
  reverseForOrder,
  getOrderCommissionSummary
};
