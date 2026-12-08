const RouletteRound = require('../models/RouletteRound');
const RouletteBet = require('../models/RouletteBet');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const ApiResponse = require('../utils/ApiResponse');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const {
  ROULETTE_ROUND_STATUS,
  ROULETTE_BET_STATUS,
  TRANSACTION_TYPES
} = require('../constants');
const {
  getOrCreateCurrentRouletteRound,
  BETTING_DURATION_SEC,
  CALCULATE_DURATION_SEC,
  SPIN_DURATION_SEC,
  WIN_ANIMATION_SEC,
  COOLDOWN_SEC,
  ROUND_DURATION_SEC
} = require('../services/rouletteEngine');
const { emitWalletUpdate } = require('../services/socketService');

// @desc    Get current active Roulette round & countdown
// @route   GET /api/v1/roulette/current
const getCurrentRouletteRound = asyncHandler(async (req, res) => {
  const currentRound = await getOrCreateCurrentRouletteRound();
  const now = new Date();
  const nowMs = now.getTime();

  const startMs = new Date(currentRound.startTime).getTime();
  const bettingEndMs = new Date(currentRound.bettingEndTime).getTime();
  const spinStartMs = new Date(currentRound.spinStartTime).getTime();
  const spinEndMs = new Date(currentRound.spinEndTime).getTime();
  const winEndMs = new Date(currentRound.winEndTime).getTime();
  const roundEndMs = new Date(currentRound.endTime).getTime();

  const isBetting = currentRound.status === ROULETTE_ROUND_STATUS.OPEN && nowMs < bettingEndMs;
  const isCalculating = !isBetting && nowMs < spinStartMs;
  const isSpinning = !isBetting && !isCalculating && nowMs < spinEndMs;
  const isWinReveal = !isBetting && !isCalculating && !isSpinning && nowMs < winEndMs;
  const isCooldown = !isBetting && !isCalculating && !isSpinning && !isWinReveal && nowMs < roundEndMs;

  const remainingSeconds = isBetting
    ? Math.max(0, Math.ceil((bettingEndMs - nowMs) / 1000))
    : 0;
  const calcRemainingSeconds = isCalculating
    ? Math.max(0, Math.ceil((spinStartMs - nowMs) / 1000))
    : 0;
  const spinRemainingSeconds = isSpinning
    ? Math.max(0, Math.ceil((spinEndMs - nowMs) / 1000))
    : 0;
  const winRemainingSeconds = isWinReveal
    ? Math.max(0, Math.ceil((winEndMs - nowMs) / 1000))
    : 0;
  const cooldownRemainingSeconds = isCooldown
    ? Math.max(0, Math.ceil((roundEndMs - nowMs) / 1000))
    : 0;

  const phase = isBetting
    ? 'betting'
    : isCalculating
    ? 'calculating'
    : isSpinning
    ? 'spinning'
    : isWinReveal
    ? 'win_reveal'
    : 'cooldown';

  res.status(200).json(
    new ApiResponse(
      200,
      {
        round: currentRound,
        serverTime: now,
        phase,
        remainingSeconds,
        calcRemainingSeconds,
        spinRemainingSeconds,
        winRemainingSeconds,
        cooldownRemainingSeconds,
        bettingDurationSeconds: BETTING_DURATION_SEC,
        calcDurationSeconds: CALCULATE_DURATION_SEC,
        spinDurationSeconds: SPIN_DURATION_SEC,
        winDurationSeconds: WIN_ANIMATION_SEC,
        cooldownDurationSeconds: COOLDOWN_SEC,
        totalRoundSeconds: ROUND_DURATION_SEC,
        multiplier: 36
      },
      'Current roulette round retrieved'
    )
  );
});

// @desc    Place bet(s) on current roulette round (0-36)
// @route   POST /api/v1/roulette/bet
const placeRouletteBet = asyncHandler(async (req, res) => {
  const userId = req.user._id;
  const { bets } = req.body; // Array: [{ number: 17, coins: 50 }, ...] OR single { number, coins }

  let rawBets = [];
  if (Array.isArray(bets)) {
    rawBets = bets;
  } else if (bets && typeof bets === 'object') {
    rawBets = Object.entries(bets).map(([k, v]) => ({ number: Number(k), coins: Number(v) }));
  } else if (req.body?.number !== undefined && req.body?.coins !== undefined) {
    rawBets = [{ number: req.body.number, coins: req.body.coins }];
  }

  const betsToPlace = rawBets.filter(
    (b) => b && typeof b === 'object' && (b.coins !== undefined || b.amount !== undefined)
  );

  if (!betsToPlace || betsToPlace.length === 0) {
    throw new ApiError(400, 'Please provide at least one bet');
  }

  // Validate bets format
  let totalCoinsRequired = 0;
  for (const b of betsToPlace) {
    const num = Number(b.number);
    const coins = Number(b.coins !== undefined ? b.coins : b.amount);

    if (isNaN(num) || num < 0 || num > 36 || !Number.isInteger(num)) {
      throw new ApiError(400, `Invalid roulette number: ${b.number}. Must be an integer between 0 and 36.`);
    }

    if (isNaN(coins) || coins < 1) {
      throw new ApiError(400, `Invalid bet amount: ${b.coins}. Must be at least 1 coin.`);
    }

    totalCoinsRequired += coins;
  }

  // Check active round
  const currentRound = await getOrCreateCurrentRouletteRound();
  const now = new Date();
  if (
    currentRound.status !== ROULETTE_ROUND_STATUS.OPEN ||
    now >= new Date(currentRound.bettingEndTime)
  ) {
    throw new ApiError(400, 'Betting for this round is closed. Please wait for the next round.');
  }

  // Check user balance
  const user = await User.findById(userId);
  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  if (user.walletBalance < totalCoinsRequired) {
    throw new ApiError(
      400,
      `Insufficient balance. You need ${totalCoinsRequired} coins, but you have ${user.walletBalance} coins.`
    );
  }

  // Deduct balance
  const balanceBefore = user.walletBalance;
  user.walletBalance -= totalCoinsRequired;
  await user.save();

  // Create bets
  const createdBets = [];
  for (const b of betsToPlace) {
    const coins = Number(b.coins);
    const num = Number(b.number);
    const bet = await RouletteBet.create({
      userId,
      roundId: currentRound._id,
      number: num,
      coins,
      multiplier: 36,
      potentialWin: coins * 36,
      status: ROULETTE_BET_STATUS.PENDING
    });
    createdBets.push(bet);
  }

  // Update round total metrics
  await RouletteRound.findByIdAndUpdate(currentRound._id, {
    $inc: {
      totalBets: createdBets.length,
      totalCoins: totalCoinsRequired
    }
  });

  // Create transaction record
  const transaction = await Transaction.create({
    userId,
    amount: -totalCoinsRequired,
    type: TRANSACTION_TYPES.ROULETTE_BET,
    description: `Placed ${createdBets.length} bet(s) on Roulette round ${currentRound.roundNumber}`,
    balanceBefore,
    balanceAfter: user.walletBalance,
    referenceId: currentRound._id,
    referenceModel: 'RouletteRound'
  });

  emitWalletUpdate(userId, user.walletBalance, transaction);

  res.status(201).json(
    new ApiResponse(
      201,
      {
        bets: createdBets,
        walletBalance: user.walletBalance,
        totalWagered: totalCoinsRequired
      },
      'Roulette bet placed successfully'
    )
  );
});

// @desc    Get past declared roulette rounds (History)
// @route   GET /api/v1/roulette/history
const getRouletteHistory = asyncHandler(async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit || '30', 10), 100);

  const history = await RouletteRound.find({
    isDeclared: true
  })
    .sort({ declaredAt: -1, startTime: -1 })
    .limit(limit)
    .select(
      'roundNumber winningNumber winningColor totalBets totalCoins totalPayout adminProfit declaredAt'
    );

  res.status(200).json(
    new ApiResponse(200, { history }, 'Roulette history retrieved successfully')
  );
});

// @desc    Get user's bets for current or recent roulette rounds
// @route   GET /api/v1/roulette/my-bets
const getMyRouletteBets = asyncHandler(async (req, res) => {
  const userId = req.user._id;
  const currentRound = await getOrCreateCurrentRouletteRound();

  const activeBets = await RouletteBet.find({
    userId,
    roundId: currentRound._id
  }).sort({ createdAt: -1 });

  const recentBets = await RouletteBet.find({
    userId,
    roundId: { $ne: currentRound._id }
  })
    .sort({ createdAt: -1 })
    .limit(20)
    .populate('roundId', 'roundNumber winningNumber winningColor isDeclared');

  res.status(200).json(
    new ApiResponse(
      200,
      {
        activeBets,
        recentBets
      },
      'User roulette bets retrieved'
    )
  );
});

module.exports = {
  getCurrentRouletteRound,
  placeRouletteBet,
  getRouletteHistory,
  getMyRouletteBets
};
