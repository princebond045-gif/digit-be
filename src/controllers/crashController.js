const User = require('../models/User');
const Transaction = require('../models/Transaction');
const CrashRound = require('../models/CrashRound');
const CrashBet = require('../models/CrashBet');
const ApiResponse = require('../utils/ApiResponse');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { CRASH_ROUND_STATUS, CRASH_BET_STATUS, TRANSACTION_TYPES } = require('../constants');
const { emitWalletUpdate, getSocket } = require('../services/socketService');
const crashEngine = require('../services/crashEngine');

// @desc    Place a bet in the active Crash / Aviator round
// @route   POST /api/v1/crash/bet
const placeBet = asyncHandler(async (req, res) => {
  const { amount, autoCashout } = req.body;
  const betCoins = parseInt(amount, 10);

  if (isNaN(betCoins) || betCoins < 1) {
    throw new ApiError(400, 'Bet amount must be at least 1 coin');
  }

  const phase = crashEngine.getPhase();
  const currentRound = crashEngine.getCurrentRound();

  if (phase !== CRASH_ROUND_STATUS.BETTING || !currentRound) {
    throw new ApiError(400, 'Betting is closed for this round. Please wait for the next flight!');
  }

  // Check if user has already placed a bet in this round
  const existingBet = await CrashBet.findOne({
    roundId: currentRound._id,
    userId: req.user._id,
    status: CRASH_BET_STATUS.ACTIVE
  });

  // Atomically check balance and deduct coins
  const user = await User.findOneAndUpdate(
    { _id: req.user._id, walletBalance: { $gte: betCoins } },
    { $inc: { walletBalance: -betCoins } },
    { new: true }
  );

  if (!user) {
    throw new ApiError(400, 'Insufficient coin balance in your wallet');
  }

  // Parse auto cashout multiplier if provided
  let parsedAutoCashout = null;
  if (autoCashout) {
    const ac = parseFloat(autoCashout);
    if (!isNaN(ac) && ac >= 1.01) {
      parsedAutoCashout = Math.floor(ac * 100) / 100;
    }
  }

  // If user already placed a bet, allow adding to the bet while betting countdown is open!
  if (existingBet) {
    existingBet.amount += betCoins;
    if (parsedAutoCashout) existingBet.autoCashout = parsedAutoCashout;
    await existingBet.save();

    const tx = await Transaction.create({
      userId: user._id,
      type: TRANSACTION_TYPES.CRASH_BET,
      amount: -betCoins,
      balanceBefore: user.walletBalance + betCoins,
      balanceAfter: user.walletBalance,
      referenceId: existingBet._id,
      description: `Aviator Bet top-up (+${betCoins}) for round ${currentRound.roundNumber}`
    });

    emitWalletUpdate(user._id, user.walletBalance, tx);
    crashEngine.updateBetAmount(existingBet._id, existingBet.amount);

    const io = getSocket();
    if (io) {
      io.emit('crash_new_bet', {
        _id: existingBet._id,
        userName: existingBet.userName,
        amount: betCoins,
        totalBetAmount: existingBet.amount,
        jackpotAmount: crashEngine.getLiveJackpotPool(),
        onlinePlayers: Math.max(1, io.of('/').sockets.size)
      });
    }

    return res.status(200).json(
      new ApiResponse(200, {
        bet: existingBet,
        walletBalance: user.walletBalance
      }, `Bet increased to ₹${existingBet.amount}!`)
    );
  }

  // Casino Style Player ID: player_XXXXX matching platform reference style
  const rawIdentifier = (user.phone || user.name || '99').trim();
  const cleanId = rawIdentifier.replace(/[^0-9a-zA-Z]/g, '');
  const shortId = cleanId.length >= 4 ? cleanId.slice(-4) : (user._id ? user._id.toString().slice(-4) : '7k9');
  const maskedName = `player_${shortId}`;

  // Create Bet document
  const crashBet = await CrashBet.create({
    userId: user._id,
    userName: maskedName,
    roundId: currentRound._id,
    amount: betCoins,
    autoCashout: parsedAutoCashout,
    status: CRASH_BET_STATUS.ACTIVE
  });

  // Create transaction record
  const tx = await Transaction.create({
    userId: user._id,
    type: TRANSACTION_TYPES.CRASH_BET,
    amount: -betCoins,
    balanceBefore: user.walletBalance + betCoins,
    balanceAfter: user.walletBalance,
    referenceId: crashBet._id,
    description: `Aviator Bet for round ${currentRound.roundNumber}`
  });

  emitWalletUpdate(user._id, user.walletBalance, tx);

  // Register in in-memory engine
  crashEngine.registerBet(crashBet);

  // Broadcast to other players
  const io = getSocket();
  if (io) {
    io.emit('crash_new_bet', {
      _id: crashBet._id,
      userName: crashBet.userName,
      amount: crashBet.amount,
      totalBetAmount: crashBet.amount,
      jackpotAmount: crashEngine.getLiveJackpotPool(),
      onlinePlayers: Math.max(1, io.of('/').sockets.size)
    });
  }

  res.status(201).json(
    new ApiResponse(201, {
      bet: crashBet,
      walletBalance: user.walletBalance
    }, 'Bet placed successfully!')
  );
});

// @desc    Manually cash out during active flight
// @route   POST /api/v1/crash/cashout
const cashout = asyncHandler(async (req, res) => {
  try {
    const result = await crashEngine.manualCashout(req.user._id);
    const user = await User.findById(req.user._id);

    res.status(200).json(
      new ApiResponse(200, {
        multiplier: result.multiplier,
        winAmount: result.winAmount,
        walletBalance: user ? user.walletBalance : 0
      }, `Successfully cashed out at ${result.multiplier}x!`)
    );
  } catch (err) {
    throw new ApiError(400, err.message || 'Cashout failed');
  }
});

// @desc    Get current real-time Crash game state
// @route   GET /api/v1/crash/state
const getState = asyncHandler(async (req, res) => {
  const userId = req.user ? req.user._id : null;
  const state = crashEngine.getEngineState(userId);

  res.status(200).json(
    new ApiResponse(200, state, 'Crash state retrieved successfully')
  );
});

// @desc    Get last 25 crashed multipliers for history ribbon
// @route   GET /api/v1/crash/history
const getHistory = asyncHandler(async (req, res) => {
  const history = await CrashRound.find({ status: CRASH_ROUND_STATUS.CRASHED })
    .sort({ createdAt: -1 })
    .limit(30)
    .select('roundNumber crashMultiplier createdAt');

  res.status(200).json(
    new ApiResponse(200, { history }, 'Crash history retrieved successfully')
  );
});

module.exports = {
  placeBet,
  cashout,
  getState,
  getHistory
};
