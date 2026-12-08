const Slot = require('../models/Slot');
const Bet = require('../models/Bet');
const User = require('../models/User');
const Setting = require('../models/Setting');
const Withdrawal = require('../models/Withdrawal');
const CrashRound = require('../models/CrashRound');
const CrashBet = require('../models/CrashBet');
const RouletteRound = require('../models/RouletteRound');
const RouletteBet = require('../models/RouletteBet');
const ColorRound = require('../models/ColorRound');
const ColorBet = require('../models/ColorBet');
const ApiResponse = require('../utils/ApiResponse');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { BET_TYPES, BET_STATUS, SLOT_STATUS, TRANSACTION_TYPES, ROLES, WITHDRAWAL_STATUS, CRASH_ROUND_STATUS } = require('../constants');
const { getOrCreateCurrentSlot } = require('../services/slotScheduler');
const { declareResultForSlot } = require('../services/payoutService');
const { determineWinningNumber } = require('../services/winningEngine');
const crashEngine = require('../services/crashEngine');
const config = require('../config/config');
const auditService = require('../services/auditService');
const walletService = require('../services/walletService');
const { round2 } = require('../utils/money');

// Helper to compile number matrix for single (0-9) or double (10-99)
const buildNumberMatrix = (gameType, bets, multiplier) => {
  const min = gameType === BET_TYPES.SINGLE ? 0 : 10;
  const max = gameType === BET_TYPES.SINGLE ? 9 : 99;

  const matrixMap = {};
  for (let i = min; i <= max; i++) {
    matrixMap[i] = {
      number: i,
      users: new Set(),
      totalCoins: 0,
      totalBets: 0,
      potentialPayout: 0
    };
  }

  for (const bet of bets) {
    if (bet.gameType === gameType && matrixMap[bet.number]) {
      matrixMap[bet.number].users.add(bet.userId.toString());
      matrixMap[bet.number].totalCoins += bet.coins;
      matrixMap[bet.number].totalBets += 1;
    }
  }

  const matrix = [];
  let totalCoinsPool = 0;

  for (let i = min; i <= max; i++) {
    const item = matrixMap[i];
    const payout = item.totalCoins * multiplier;
    totalCoinsPool += item.totalCoins;

    matrix.push({
      number: i,
      userCount: item.users.size,
      totalCoins: item.totalCoins,
      totalBets: item.totalBets,
      potentialPayout: payout,
      // Admin net balance if this number wins: (Total Pool - this number's payout)
      adminNetOutcome: 0 // Will compute below once totalCoinsPool is known
    });
  }

  // Update admin net outcome
  matrix.forEach((m) => {
    m.adminNetOutcome = totalCoinsPool - m.potentialPayout;
  });

  return { matrix, totalCoinsPool };
};

// @desc    Get live slot breakdown per number & user bets
// @route   GET /api/v1/admin/slot-summary
const getSlotBetSummary = asyncHandler(async (req, res) => {
  const { slotId } = req.query;

  let slot = null;
  if (slotId) {
    slot = await Slot.findById(slotId);
  } else {
    slot = await getOrCreateCurrentSlot();
  }

  if (!slot) {
    throw new ApiError(404, 'Slot not found');
  }

  // Get active settings (multipliers)
  let setting = await Setting.findOne({ key: 'main_game_config' });
  const singleMultiplier = setting?.singleMultiplier || config.defaultSingleMultiplier;
  const doubleMultiplier = setting?.doubleMultiplier || config.defaultDoubleMultiplier;

  // Fetch all bets in this slot with User populated
  const allBets = await Bet.find({ slotId: slot._id })
    .populate('userId', 'name phone walletBalance')
    .sort({ createdAt: -1 });

  // Filter single bets & double bets
  const singleBets = allBets.filter((b) => b.gameType === BET_TYPES.SINGLE);
  const doubleBets = allBets.filter((b) => b.gameType === BET_TYPES.DOUBLE);

  const singleAnalysis = buildNumberMatrix(BET_TYPES.SINGLE, singleBets, singleMultiplier);
  const doubleAnalysis = buildNumberMatrix(BET_TYPES.DOUBLE, doubleBets, doubleMultiplier);

  // Compute 30:70 AI Recommendations for both modes
  const singleRecommendation = await determineWinningNumber({
    slotId: slot._id,
    gameType: BET_TYPES.SINGLE,
    multiplier: singleMultiplier,
    targetPayoutRatio: setting?.targetUserPayoutRatio ?? 0.30
  });

  const doubleRecommendation = await determineWinningNumber({
    slotId: slot._id,
    gameType: BET_TYPES.DOUBLE,
    multiplier: doubleMultiplier,
    targetPayoutRatio: setting?.targetUserPayoutRatio ?? 0.30
  });

  // User-wise detailed breakdown
  const userBetList = allBets.map((b) => ({
    betId: b._id,
    user: {
      id: b.userId?._id,
      name: b.userId?.name || 'Unknown',
      phone: b.userId?.phone || 'N/A'
    },
    gameType: b.gameType,
    number: b.number,
    coins: b.coins,
    multiplier: b.multiplier,
    potentialWin: b.potentialWin,
    status: b.status,
    winAmount: b.winAmount,
    createdAt: b.createdAt
  }));

  res.status(200).json(
    new ApiResponse(
      200,
      {
        slot,
        singleAnalysis: {
          multiplier: singleMultiplier,
          totalPool: singleAnalysis.totalCoinsPool,
          totalBets: singleBets.length,
          matrix: singleAnalysis.matrix,
          aiRecommendation: singleRecommendation
        },
        doubleAnalysis: {
          multiplier: doubleMultiplier,
          totalPool: doubleAnalysis.totalCoinsPool,
          totalBets: doubleBets.length,
          matrix: doubleAnalysis.matrix,
          aiRecommendation: doubleRecommendation
        },
        userBets: userBetList
      },
      'Slot bet summary retrieved'
    )
  );
});

// @desc    Admin declares winner for a slot
// @route   POST /api/v1/admin/declare-winner
const declareWinner = asyncHandler(async (req, res) => {
  const { slotId, gameType, winningNumber } = req.body;

  if (!slotId || !gameType || winningNumber === undefined || winningNumber === null) {
    throw new ApiError(400, 'slotId, gameType, and winningNumber are required');
  }

  const result = await declareResultForSlot({
    slotId,
    gameType,
    winningNumber,
    declaredByAdminId: req.user._id
  });

  await auditService.logAdminAction({
    admin: req.user,
    action: 'DECLARE_WINNER',
    entityType: 'Slot',
    entityId: slotId,
    after: { gameType, winningNumber },
    reason: 'Admin declared slot winner',
    req
  });

  res.status(200).json(new ApiResponse(200, result, 'Winner declared and winnings credited successfully!'));
});

// @desc    Get slots that are pending winner declaration
// @route   GET /api/v1/admin/pending-slots
const getPendingSlots = asyncHandler(async (req, res) => {
  // Slots that have ended or closed, but either single or double is not yet declared
  const slots = await Slot.find({
    $or: [{ isSingleDeclared: false }, { isDoubleDeclared: false }]
  })
    .sort({ startTime: -1 })
    .limit(50);

  res.status(200).json(new ApiResponse(200, slots, 'Pending declaration slots retrieved'));
});

// @desc    Get all users list with search & balances
// @route   GET /api/v1/admin/users
const getAllUsers = asyncHandler(async (req, res) => {
  const { search = '', page = 1, limit = 50 } = req.query;

  const pageNum = parseInt(page, 10);
  const limitNum = parseInt(limit, 10);
  const skip = (pageNum - 1) * limitNum;

  const query = {};
  if (search) {
    query.$or = [
      { name: { $regex: search, $options: 'i' } },
      { phone: { $regex: search, $options: 'i' } },
      { referralCode: { $regex: search, $options: 'i' } }
    ];
  }

  const total = await User.countDocuments(query);
  const users = await User.find(query)
    .select('-password')
    .populate('referredBy', 'name phone referralCode')
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limitNum);

  res.status(200).json(
    new ApiResponse(
      200,
      {
        users,
        pagination: {
          total,
          page: pageNum,
          pages: Math.ceil(total / limitNum)
        }
      },
      'Users list retrieved'
    )
  );
});

// @desc    Admin adjusts user wallet (Credit or Deduct coins)
// @route   POST /api/v1/admin/adjust-wallet
const adjustUserWallet = asyncHandler(async (req, res) => {
  const { userId, amount, type, note, idempotencyKey } = req.body;

  const adjustment = round2(amount);
  if (!Number.isFinite(adjustment) || adjustment === 0) {
    throw new ApiError(400, 'Amount must be a non-zero number');
  }

  const user = await User.findById(userId);
  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  const isCredit = type === 'credit';
  const absAmount = round2(Math.abs(adjustment));
  const balanceBefore = round2(user.walletBalance);

  const operation = isCredit
    ? await walletService.creditUser({
        userId: user._id,
        amount: absAmount,
        type: TRANSACTION_TYPES.ADMIN_RECHARGE,
        source: 'admin_adjustment',
        description: note || `Admin recharge of ${absAmount} coins`,
        idempotencyKey: idempotencyKey || null,
        createdBy: 'admin',
        adminId: req.user._id,
        metadata: { adjustmentType: 'credit' }
      })
    : await walletService.debitUser({
        userId: user._id,
        amount: absAmount,
        type: TRANSACTION_TYPES.ADMIN_DEDUCT,
        source: 'admin_adjustment',
        description: note || `Admin deduction of ${absAmount} coins`,
        idempotencyKey: idempotencyKey || null,
        createdBy: 'admin',
        adminId: req.user._id,
        metadata: { adjustmentType: 'debit' }
      });

  await auditService.logAdminAction({
    admin: req.user,
    action: isCredit ? 'WALLET_ADJUST_CREDIT' : 'WALLET_ADJUST_DEBIT',
    entityType: 'User',
    entityId: user._id,
    before: { walletBalance: balanceBefore },
    after: { walletBalance: round2(operation.user.walletBalance) },
    reason: note || '',
    req
  });

  res.status(200).json(
    new ApiResponse(
      200,
      {
        user: {
          id: operation.user._id,
          name: operation.user.name,
          phone: operation.user.phone,
          walletBalance: operation.user.walletBalance
        },
        transaction: operation.transaction
      },
      `Wallet ${isCredit ? 'credited' : 'debited'} successfully`
    )
  );
});

// @desc    Get / Update system settings
// @route   GET & PUT /api/v1/admin/settings
const getSettings = asyncHandler(async (req, res) => {
  let setting = await Setting.findOne({ key: 'main_game_config' });
  if (!setting) {
    setting = await Setting.create({
      key: 'main_game_config',
      singleMultiplier: config.defaultSingleMultiplier,
      doubleMultiplier: config.defaultDoubleMultiplier,
      slotDurationMinutes: config.slotDurationMinutes
    });
  }
  res.status(200).json(new ApiResponse(200, setting, 'Settings retrieved'));
});

const updateSettings = asyncHandler(async (req, res) => {
  const {
    singleMultiplier,
    doubleMultiplier,
    slotDurationMinutes,
    minBetCoins,
    maxBetCoins,
    declarationMode,
    targetUserPayoutRatio,
    targetAdminProfitRatio
  } = req.body;

  let setting = await Setting.findOne({ key: 'main_game_config' });
  if (!setting) {
    setting = new Setting({ key: 'main_game_config' });
  }

  const before = setting.isNew ? null : setting.toObject();

  if (singleMultiplier !== undefined) setting.singleMultiplier = Number(singleMultiplier);
  if (doubleMultiplier !== undefined) setting.doubleMultiplier = Number(doubleMultiplier);
  if (slotDurationMinutes !== undefined) setting.slotDurationMinutes = Number(slotDurationMinutes);
  if (minBetCoins !== undefined) setting.minBetCoins = Number(minBetCoins);
  if (maxBetCoins !== undefined) setting.maxBetCoins = Number(maxBetCoins);
  if (declarationMode !== undefined) setting.declarationMode = declarationMode;
  if (targetUserPayoutRatio !== undefined) {
    setting.targetUserPayoutRatio = Number(targetUserPayoutRatio);
    if (targetAdminProfitRatio === undefined) {
      setting.targetAdminProfitRatio = Number((1 - setting.targetUserPayoutRatio).toFixed(2));
    }
  }
  if (targetAdminProfitRatio !== undefined) setting.targetAdminProfitRatio = Number(targetAdminProfitRatio);

  await setting.save();

  await auditService.logAdminAction({
    admin: req.user,
    action: 'GAME_SETTINGS_UPDATE',
    entityType: 'Setting',
    entityId: setting._id,
    before,
    after: setting.toObject(),
    reason: req.body.reason || '',
    req
  });

  res.status(200).json(new ApiResponse(200, setting, 'Settings updated successfully'));
});

// @desc    High level platform overview & metrics (Across Digit, Roulette & Aviator)
// @route   GET /api/v1/admin/overview
const getAdminOverview = asyncHandler(async (req, res) => {
  const totalUsers = await User.countDocuments({ role: ROLES.USER });
  const totalSlots = await Slot.countDocuments();
  const totalRouletteRounds = await RouletteRound.countDocuments();
  const totalColorRounds = await ColorRound.countDocuments();

  // 1. Aggregate Single & Double Digit bets separately
  const digitAgg = await Bet.aggregate([
    {
      $group: {
        _id: '$gameType', // 'single' or 'double'
        totalWagered: { $sum: '$coins' },
        totalWon: { $sum: '$winAmount' },
        totalBetsCount: { $sum: 1 }
      }
    }
  ]);

  let singleStats = { totalWagered: 0, totalWon: 0, totalBetsCount: 0 };
  let doubleStats = { totalWagered: 0, totalWon: 0, totalBetsCount: 0 };

  digitAgg.forEach((item) => {
    if (item._id === 'single') singleStats = item;
    else if (item._id === 'double') doubleStats = item;
  });

  const totalDigitWagered = singleStats.totalWagered + doubleStats.totalWagered;
  const totalDigitWon = singleStats.totalWon + doubleStats.totalWon;
  const totalDigitBets = singleStats.totalBetsCount + doubleStats.totalBetsCount;

  // 2. Aggregate Roulette Bets
  const rouletteAgg = await RouletteBet.aggregate([
    {
      $group: {
        _id: null,
        totalWagered: { $sum: '$coins' },
        totalWon: { $sum: '$winAmount' },
        totalBetsCount: { $sum: 1 }
      }
    }
  ]);
  const rouletteSummary = rouletteAgg[0] || { totalWagered: 0, totalWon: 0, totalBetsCount: 0 };
  const rouletteGrossProfit = rouletteSummary.totalWagered - rouletteSummary.totalWon;

  // 3. Aggregate Aviator / Crash stats
  const crashAgg = await CrashBet.aggregate([
    {
      $group: {
        _id: null,
        totalWagered: { $sum: '$amount' },
        totalWon: { $sum: '$winAmount' },
        totalBetsCount: { $sum: 1 }
      }
    }
  ]);
  const crashSummary = crashAgg[0] || { totalWagered: 0, totalWon: 0, totalBetsCount: 0 };
  const crashRoundsCount = await CrashRound.countDocuments();
  const crashGrossProfit = crashSummary.totalWagered - crashSummary.totalPayout || (crashSummary.totalWagered - crashSummary.totalWon);

  // 4. Aggregate Color Prediction Bets
  const colorAgg = await ColorBet.aggregate([
    {
      $group: {
        _id: null,
        totalWagered: { $sum: '$coins' },
        totalWon: { $sum: '$winAmount' },
        totalBetsCount: { $sum: 1 }
      }
    }
  ]);
  const colorSummary = colorAgg[0] || { totalWagered: 0, totalWon: 0, totalBetsCount: 0 };
  const colorGrossProfit = colorSummary.totalWagered - colorSummary.totalWon;

  // 5. Combined Platform Financial Totals
  const combinedWagered = totalDigitWagered + rouletteSummary.totalWagered + crashSummary.totalWagered + colorSummary.totalWagered;
  const combinedPayout = totalDigitWon + rouletteSummary.totalWon + crashSummary.totalWon + colorSummary.totalWon;
  const combinedGrossProfit = combinedWagered - combinedPayout;
  const combinedBetsCount = totalDigitBets + rouletteSummary.totalBetsCount + crashSummary.totalBetsCount + colorSummary.totalBetsCount;

  res.status(200).json(
    new ApiResponse(
      200,
      {
        totalUsers,
        totalSlots,
        totalRouletteRounds,
        totalBetsCount: combinedBetsCount,
        totalWageredCoins: combinedWagered,
        totalPayoutCoins: combinedPayout,
        grossProfitCoins: combinedGrossProfit,
        breakdown: {
          singleDigit: {
            totalWageredCoins: singleStats.totalWagered,
            totalPayoutCoins: singleStats.totalWon,
            grossProfitCoins: singleStats.totalWagered - singleStats.totalWon,
            totalBetsCount: singleStats.totalBetsCount
          },
          doubleDigit: {
            totalWageredCoins: doubleStats.totalWagered,
            totalPayoutCoins: doubleStats.totalWon,
            grossProfitCoins: doubleStats.totalWagered - doubleStats.totalWon,
            totalBetsCount: doubleStats.totalBetsCount
          },
          roulette: {
            totalRounds: totalRouletteRounds,
            totalWageredCoins: rouletteSummary.totalWagered,
            totalPayoutCoins: rouletteSummary.totalWon,
            grossProfitCoins: rouletteGrossProfit,
            totalBetsCount: rouletteSummary.totalBetsCount
          },
          aviator: {
            totalRounds: crashRoundsCount,
            totalWageredCoins: crashSummary.totalWagered,
            totalPayoutCoins: crashSummary.totalWon,
            grossProfitCoins: crashGrossProfit,
            totalBetsCount: crashSummary.totalBetsCount
          },
          color: {
            totalRounds: totalColorRounds,
            totalWageredCoins: colorSummary.totalWagered,
            totalPayoutCoins: colorSummary.totalWon,
            grossProfitCoins: colorGrossProfit,
            totalBetsCount: colorSummary.totalBetsCount
          }
        },
        aviator: {
          totalRounds: crashRoundsCount,
          totalWageredCoins: crashSummary.totalWagered,
          totalPayoutCoins: crashSummary.totalWon,
          grossProfitCoins: crashGrossProfit
        }
      },
      'Admin overview retrieved'
    )
  );
});

// @desc    Get all withdrawal requests with status filter
// @route   GET /api/v1/admin/withdrawals
const getAllWithdrawals = asyncHandler(async (req, res) => {
  const { status, page = 1, limit = 50 } = req.query;

  const pageNum = parseInt(page, 10);
  const limitNum = parseInt(limit, 10);
  const skip = (pageNum - 1) * limitNum;

  const query = {};
  if (status && status !== 'all') {
    query.status = status;
  }

  const total = await Withdrawal.countDocuments(query);
  const withdrawals = await Withdrawal.find(query)
    .populate('userId', 'name phone email walletBalance')
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limitNum);

  res.status(200).json(
    new ApiResponse(
      200,
      {
        withdrawals,
        pagination: {
          total,
          page: pageNum,
          pages: Math.ceil(total / limitNum)
        }
      },
      'Withdrawals retrieved'
    )
  );
});

// @desc    Admin approves withdrawal request
// @route   POST /api/v1/admin/withdrawals/:id/approve
const approveWithdrawal = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { transactionReference, adminNote } = req.body;

  const withdrawal = await Withdrawal.findById(id).populate('userId');
  if (!withdrawal) {
    throw new ApiError(404, 'Withdrawal request not found');
  }

  if (withdrawal.status !== WITHDRAWAL_STATUS.PENDING) {
    throw new ApiError(400, `Withdrawal is already ${withdrawal.status}`);
  }

  const before = {
    status: withdrawal.status,
    transactionReference: withdrawal.transactionReference,
    adminNote: withdrawal.adminNote
  };

  withdrawal.status = WITHDRAWAL_STATUS.COMPLETED;
  withdrawal.transactionReference = transactionReference || 'PAID_BY_ADMIN';
  withdrawal.adminNote = adminNote || 'Approved and transferred';
  withdrawal.approvedAt = new Date();
  withdrawal.processedAt = new Date();
  withdrawal.processedBy = req.user._id;
  await withdrawal.save();

  // Coins were already debited atomically at request time. Do not post a
  // positive ledger row here: it would break the wallet reconciliation invariant.
  await auditService.logAdminAction({
    admin: req.user,
    action: 'WITHDRAWAL_APPROVE',
    entityType: 'Withdrawal',
    entityId: withdrawal._id,
    before,
    after: {
      status: withdrawal.status,
      transactionReference: withdrawal.transactionReference,
      adminNote: withdrawal.adminNote
    },
    reason: adminNote || 'Withdrawal approved and transferred',
    req
  });

  res.status(200).json(
    new ApiResponse(200, withdrawal, 'Withdrawal approved successfully!')
  );
});

// @desc    Admin rejects withdrawal request (Refunds coins back to user)
// @route   POST /api/v1/admin/withdrawals/:id/reject
const rejectWithdrawal = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { reason } = req.body;

  const withdrawal = await Withdrawal.findById(id);
  if (!withdrawal) {
    throw new ApiError(404, 'Withdrawal request not found');
  }

  if (withdrawal.status !== WITHDRAWAL_STATUS.PENDING) {
    throw new ApiError(400, `Withdrawal is already ${withdrawal.status}`);
  }

  const user = await User.findById(withdrawal.userId);
  if (!user) {
    throw new ApiError(404, 'Withdrawal user not found');
  }

  const before = {
    status: withdrawal.status,
    adminNote: withdrawal.adminNote,
    walletBalance: round2(user.walletBalance)
  };

  const { user: updatedUser, transaction } = await walletService.creditUser({
    userId: user._id,
    amount: withdrawal.amount,
    type: TRANSACTION_TYPES.WITHDRAWAL_REFUND,
    source: 'withdrawal',
    description: `Withdrawal refund of ${withdrawal.amount} coins (Reason: ${reason || 'Rejected by admin'})`,
    referenceId: withdrawal._id,
    referenceType: 'Withdrawal',
    idempotencyKey: `withdrawal-refund:${withdrawal._id}`,
    createdBy: 'admin',
    adminId: req.user._id,
    metadata: { withdrawalId: withdrawal._id }
  });

  withdrawal.status = WITHDRAWAL_STATUS.REJECTED;
  withdrawal.adminNote = reason || 'Rejected by admin';
  withdrawal.failureReason = reason || 'Rejected by admin';
  withdrawal.rejectedAt = new Date();
  withdrawal.processedAt = new Date();
  withdrawal.processedBy = req.user._id;
  await withdrawal.save();

  await auditService.logAdminAction({
    admin: req.user,
    action: 'WITHDRAWAL_REJECT',
    entityType: 'Withdrawal',
    entityId: withdrawal._id,
    before,
    after: {
      status: withdrawal.status,
      adminNote: withdrawal.adminNote,
      walletBalance: round2(updatedUser.walletBalance),
      refundTransactionId: transaction?._id
    },
    reason: reason || 'Withdrawal rejected',
    req
  });

  res.status(200).json(
    new ApiResponse(
      200,
      withdrawal,
      'Withdrawal rejected and coins refunded back to player wallet!'
    )
  );
});

// @desc    Get live state and historical data for Aviator Crash in Admin (with pagination)
// @route   GET /api/v1/admin/crash/live
const getAdminCrashLive = asyncHandler(async (req, res) => {
  const snapshot = crashEngine.getAdminSnapshot();

  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.max(1, Math.min(100, parseInt(req.query.limit, 10) || 20));
  const skip = (page - 1) * limit;

  // Aggregate overall crashed rounds
  const crashAgg = await CrashRound.aggregate([
    { $match: { status: CRASH_ROUND_STATUS.CRASHED } },
    {
      $group: {
        _id: null,
        totalRounds: { $sum: 1 },
        totalWagered: { $sum: '$totalWagered' },
        totalPayout: { $sum: '$totalPayout' }
      }
    }
  ]);

  const crashStats = crashAgg[0] || { totalRounds: 0, totalWagered: 0, totalPayout: 0 };
  const netProfit = crashStats.totalWagered - crashStats.totalPayout;
  const houseEdgePercent = crashStats.totalWagered > 0
    ? ((netProfit / crashStats.totalWagered) * 100).toFixed(1)
    : '0.0';

  const totalRoundsCount = await CrashRound.countDocuments({ status: CRASH_ROUND_STATUS.CRASHED });
  const totalPages = Math.ceil(totalRoundsCount / limit) || 1;

  // Paginated crashed rounds
  const recentRounds = await CrashRound.find({ status: CRASH_ROUND_STATUS.CRASHED })
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limit)
    .lean();

  res.status(200).json(
    new ApiResponse(
      200,
      {
        live: snapshot,
        kpis: {
          totalRounds: crashStats.totalRounds,
          totalWagered: crashStats.totalWagered,
          totalPayout: crashStats.totalPayout,
          netProfit,
          houseEdgePercent
        },
        recentRounds,
        pagination: {
          page,
          limit,
          total: totalRoundsCount,
          pages: totalPages
        }
      },
      'Admin Crash live state retrieved'
    )
  );
});

// @desc    Force crash current flight immediately
// @route   POST /api/v1/admin/crash/force-crash
const forceCrashNow = asyncHandler(async (req, res) => {
  const didCrash = await crashEngine.forceCrashNow();
  if (!didCrash) {
    throw new ApiError(400, 'Cannot force crash. Plane is not currently flying.');
  }

  await auditService.logAdminAction({
    admin: req.user,
    action: 'CRASH_FORCE',
    entityType: 'CrashRound',
    entityId: null,
    after: { forced: true },
    reason: 'Admin forced the current flight to crash',
    req
  });

  res.status(200).json(
    new ApiResponse(200, null, 'Flight force crashed immediately!')
  );
});

// @desc    Pre-set forced multiplier for upcoming round
// @route   POST /api/v1/admin/crash/set-multiplier
const setForcedCrashMultiplier = asyncHandler(async (req, res) => {
  const { multiplier } = req.body;
  const setVal = crashEngine.setNextCrashMultiplier(multiplier);

  await auditService.logAdminAction({
    admin: req.user,
    action: 'CRASH_SET_MULTIPLIER',
    entityType: 'CrashRound',
    entityId: null,
    after: { multiplier: setVal },
    reason: 'Admin set forced crash multiplier',
    req
  });

  res.status(200).json(
    new ApiResponse(
      200,
      { multiplier: setVal },
      setVal
        ? `Next round crash multiplier locked to ${setVal}x`
        : 'Forced multiplier reset. Smart house defense algorithm active.'
    )
  );
});

// @desc    Admin manual override for Color Prediction winning color
// @route   POST /api/v1/admin/color/override
const overrideColorWinner = asyncHandler(async (req, res) => {
  const { roundId, color } = req.body;
  const cleanColor = String(color).toLowerCase().trim();
  const validColors = ['red', 'green', 'blue', 'yellow', 'purple', 'orange'];
  if (!validColors.includes(cleanColor)) {
    throw new ApiError(400, `Invalid color. Must be one of: ${validColors.join(', ')}`);
  }
  const round = await ColorRound.findById(roundId);
  if (!round) {
    throw new ApiError(404, 'Color round not found');
  }
  if (round.isDeclared) {
    throw new ApiError(400, 'Round is already declared and finalized');
  }
  const before = { manualWinningColor: round.manualWinningColor };
  round.manualWinningColor = cleanColor;
  await round.save();

  await auditService.logAdminAction({
    admin: req.user,
    action: 'COLOR_OVERRIDE',
    entityType: 'ColorRound',
    entityId: round._id,
    before,
    after: { manualWinningColor: cleanColor },
    reason: 'Admin overrode the color round winner',
    req
  });

  res.status(200).json(
    new ApiResponse(200, { roundId: round._id, manualWinningColor: cleanColor }, 'Color round manual winner set')
  );
});

// @desc    Get / Update Manual UPI / QR Payment Configuration
// @route   GET & PUT /api/v1/admin/manual-payment-settings
const getManualPaymentSettings = asyncHandler(async (req, res) => {
  const setting = await Setting.findOne({ key: 'manual_payment_config' }).lean();
  const manual = setting?.manualPayment || {};

  res.status(200).json(
    new ApiResponse(
      200,
      {
        upiId: manual.upiId || '',
        upiName: manual.upiName || '',
        qrCodeImage: manual.qrCodeImage || '',
        instructions:
          manual.instructions ||
          'Scan QR or pay to the UPI ID, then upload your payment screenshot.'
      },
      'Manual payment settings retrieved'
    )
  );
});

const updateManualPaymentSettings = asyncHandler(async (req, res) => {
  const { upiId = '', upiName = '', qrCodeImage = '', instructions = '' } = req.body;

  const cleanQr = typeof qrCodeImage === 'string' ? qrCodeImage.trim() : '';
  if (cleanQr && !/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(cleanQr)) {
    throw new ApiError(400, 'QR code must be a valid image file');
  }
  if (cleanQr.length > 6500000) {
    throw new ApiError(400, 'QR code image is too large');
  }

  let setting = await Setting.findOne({ key: 'manual_payment_config' });
  if (!setting) {
    setting = new Setting({ key: 'manual_payment_config' });
  }

  const prev = setting.manualPayment || {};
  const before = {
    upiId: prev.upiId || '',
    upiName: prev.upiName || '',
    hasQrCodeImage: Boolean(prev.qrCodeImage),
    instructions: prev.instructions || ''
  };

  setting.manualPayment = {
    upiId: typeof upiId === 'string' ? upiId.trim() : '',
    upiName: typeof upiName === 'string' ? upiName.trim() : '',
    qrCodeImage: cleanQr,
    instructions:
      typeof instructions === 'string' && instructions.trim()
        ? instructions.trim()
        : 'Scan QR or pay to the UPI ID, then upload your payment screenshot.'
  };

  await setting.save();

  await auditService.logAdminAction({
    admin: req.user,
    action: 'MANUAL_PAYMENT_SETTINGS_UPDATE',
    entityType: 'Setting',
    entityId: setting._id,
    before,
    after: {
      upiId: setting.manualPayment.upiId,
      upiName: setting.manualPayment.upiName,
      hasQrCodeImage: Boolean(setting.manualPayment.qrCodeImage),
      instructions: setting.manualPayment.instructions
    },
    reason: 'Admin updated manual UPI / QR payment settings',
    req
  });

  res.status(200).json(
    new ApiResponse(200, setting.manualPayment, 'Manual payment settings updated successfully')
  );
});

module.exports = {
  getSlotBetSummary,
  declareWinner,
  getPendingSlots,
  getAllUsers,
  adjustUserWallet,
  getSettings,
  updateSettings,
  getManualPaymentSettings,
  updateManualPaymentSettings,
  getAdminOverview,
  getAllWithdrawals,
  approveWithdrawal,
  rejectWithdrawal,
  getAdminCrashLive,
  forceCrashNow,
  setForcedCrashMultiplier,
  overrideColorWinner
};
