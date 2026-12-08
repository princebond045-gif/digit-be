const Slot = require('../models/Slot');
const Bet = require('../models/Bet');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const ApiError = require('../utils/ApiError');
const { BET_TYPES, BET_STATUS, SLOT_STATUS, TRANSACTION_TYPES } = require('../constants');
const { emitWinnerDeclared, emitWalletUpdate } = require('./socketService');

const declareResultForSlot = async ({ slotId, gameType, winningNumber, declaredByAdminId }) => {
  // Validate number range based on gameType
  const num = parseInt(winningNumber, 10);
  if (isNaN(num)) {
    throw new ApiError(400, 'Invalid winning number');
  }

  if (gameType === BET_TYPES.SINGLE) {
    if (num < 0 || num > 9) {
      throw new ApiError(400, 'Single digit winning number must be between 0 and 9');
    }
  } else if (gameType === BET_TYPES.DOUBLE) {
    if (num < 10 || num > 99) {
      throw new ApiError(400, 'Double digit winning number must be between 10 and 99');
    }
  } else {
    throw new ApiError(400, 'Invalid game type. Must be single or double');
  }

  const now = new Date();

  // ATOMIC LOCK: Only ONE declaration can succeed per slot & gameType!
  // Any concurrent caller (another server or race condition) is immediately rejected.
  const lockQuery = {
    _id: slotId,
    ...(gameType === BET_TYPES.SINGLE
      ? { isSingleDeclared: { $ne: true } }
      : { isDoubleDeclared: { $ne: true } })
  };

  const lockUpdate = {
    $set: {
      ...(gameType === BET_TYPES.SINGLE
        ? { winningSingleDigit: num, isSingleDeclared: true, declaredSingleAt: now }
        : { winningDoubleDigit: num, isDoubleDeclared: true, declaredDoubleAt: now })
    }
  };

  const slot = await Slot.findOneAndUpdate(lockQuery, lockUpdate, { new: true });
  if (!slot) {
    const existing = await Slot.findById(slotId);
    if (!existing) {
      throw new ApiError(404, 'Slot not found');
    }
    const alreadyDeclaredNum = gameType === BET_TYPES.SINGLE
      ? existing.winningSingleDigit
      : existing.winningDoubleDigit;
    throw new ApiError(400, `${gameType.toUpperCase()} Digit winner is already declared as [${alreadyDeclaredNum}] for this round.`);
  }

  // Find all pending bets for this slot and gameType
  const bets = await Bet.find({
    slotId: slot._id,
    gameType,
    status: BET_STATUS.PENDING
  });

  let totalWinners = 0;
  let slotPayoutForThisGame = 0;

  // Process each bet atomically
  for (const bet of bets) {
    const isWinner = bet.number === num;
    const winAmount = isWinner ? bet.coins * bet.multiplier : 0;
    const nextStatus = isWinner ? BET_STATUS.WON : BET_STATUS.LOST;

    // Atomically transition bet status from PENDING to prevent double payout
    const updatedBet = await Bet.findOneAndUpdate(
      { _id: bet._id, status: BET_STATUS.PENDING },
      {
        $set: {
          status: nextStatus,
          winAmount,
          declaredAt: now
        }
      },
      { new: true }
    );

    if (!updatedBet) continue;

    if (isWinner) {
      totalWinners += 1;
      slotPayoutForThisGame += winAmount;

      // Credit user wallet atomically
      const user = await User.findByIdAndUpdate(
        bet.userId,
        { $inc: { walletBalance: winAmount } },
        { new: true }
      );

      if (user) {
        const balanceAfter = user.walletBalance;
        const balanceBefore = balanceAfter - winAmount;

        const transaction = await Transaction.create({
          userId: user._id,
          type: TRANSACTION_TYPES.BET_WON,
          amount: winAmount,
          balanceBefore,
          balanceAfter,
          referenceId: bet._id,
          description: `Won ${gameType.toUpperCase()} Digit [${num}] in ${slot.slotNumber}`
        });

        emitWalletUpdate(user._id, balanceAfter, transaction);
      }
    }
  }

  // Increment total payouts on the slot atomically
  if (slotPayoutForThisGame > 0) {
    await Slot.findByIdAndUpdate(slot._id, {
      $inc: { totalPayoutCoins: slotPayoutForThisGame }
    });
  }

  // Fetch updated slot state to check completion
  const refreshedSlot = await Slot.findById(slot._id);

  // If both single and double are declared, mark slot as DECLARED
  if (refreshedSlot.isSingleDeclared && refreshedSlot.isDoubleDeclared) {
    refreshedSlot.status = SLOT_STATUS.DECLARED;
    await refreshedSlot.save();
  } else if (refreshedSlot.status === SLOT_STATUS.OPEN && new Date() >= refreshedSlot.endTime) {
    refreshedSlot.status = SLOT_STATUS.CLOSED;
    await refreshedSlot.save();
  }

  await slot.save();

  const declarationPayload = {
    slotId: slot._id,
    slotNumber: slot.slotNumber,
    gameType,
    winningNumber: num,
    totalWinners,
    slotPayoutForThisGame,
    isSingleDeclared: slot.isSingleDeclared,
    isDoubleDeclared: slot.isDoubleDeclared,
    status: slot.status
  };

  emitWinnerDeclared(declarationPayload);

  return declarationPayload;
};

module.exports = {
  declareResultForSlot
};
