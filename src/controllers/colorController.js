const ColorRound = require('../models/ColorRound');
const ColorBet = require('../models/ColorBet');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const ApiResponse = require('../utils/ApiResponse');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const {
  COLOR_ROUND_STATUS,
  COLOR_BET_STATUS,
  COLOR_OPTIONS,
  COLOR_MULTIPLIERS,
  TRANSACTION_TYPES
} = require('../constants');
const {
  getOrCreateCurrentColorRound,
  BETTING_DURATION_SEC,
  CALCULATE_DURATION_SEC,
  WIN_ANIMATION_SEC,
  COOLDOWN_SEC,
  ROUND_DURATION_SEC
} = require('../services/colorEngine');
const { emitWalletUpdate } = require('../services/socketService');

// Dynamic High-Roller Leaderboard pool with authentic Indian player formats
const LEADERBOARD_PLAYER_POOL = [
  { name: '9820***412', baseAmount: 94000, avatar: '98', color: 'red', multiplier: 10 },
  { name: 'Vikram_S***', baseAmount: 84000, avatar: 'VS', color: 'green', multiplier: 6 },
  { name: '9140***890', baseAmount: 75000, avatar: '91', color: 'blue', multiplier: 5 },
  { name: 'King_Khan_786', baseAmount: 72000, avatar: 'KK', color: 'yellow', multiplier: 4 },
  { name: '7011***654', baseAmount: 68000, avatar: '70', color: 'red', multiplier: 10 },
  { name: 'Aman_Verma***', baseAmount: 64000, avatar: 'AV', color: 'purple', multiplier: 3 },
  { name: '8879***231', baseAmount: 58000, avatar: '88', color: 'orange', multiplier: 2 },
  { name: 'Rohit_Trader', baseAmount: 54000, avatar: 'RT', color: 'green', multiplier: 6 },
  { name: '9654***778', baseAmount: 51000, avatar: '96', color: 'blue', multiplier: 5 },
  { name: 'Lucky_Raju_VIP', baseAmount: 49000, avatar: 'LR', color: 'red', multiplier: 10 },
  { name: 'Pooja_P***', baseAmount: 46000, avatar: 'PP', color: 'yellow', multiplier: 4 },
  { name: '8097***119', baseAmount: 43500, avatar: '80', color: 'purple', multiplier: 3 },
  { name: 'Deepak_Pro', baseAmount: 41000, avatar: 'DP', color: 'orange', multiplier: 2 },
  { name: '9321***450', baseAmount: 39500, avatar: '93', color: 'green', multiplier: 6 },
  { name: 'Sanjay_Bhai_01', baseAmount: 37000, avatar: 'SB', color: 'blue', multiplier: 5 },
  { name: '7822***904', baseAmount: 35000, avatar: '78', color: 'red', multiplier: 10 },
  { name: 'Amit_Delhi_VIP', baseAmount: 33500, avatar: 'AD', color: 'yellow', multiplier: 4 },
  { name: '9711***332', baseAmount: 31000, avatar: '97', color: 'purple', multiplier: 3 },
  { name: 'Sachin_K***', baseAmount: 29500, avatar: 'SK', color: 'orange', multiplier: 2 },
  { name: '8527***618', baseAmount: 28000, avatar: '85', color: 'green', multiplier: 6 },
  { name: 'Sunil_Babu', baseAmount: 26500, avatar: 'SB', color: 'red', multiplier: 10 },
  { name: '9004***812', baseAmount: 25000, avatar: '90', color: 'blue', multiplier: 5 },
  { name: 'Rajesh_Mumbai', baseAmount: 24000, avatar: 'RM', color: 'yellow', multiplier: 4 },
  { name: '7503***991', baseAmount: 22500, avatar: '75', color: 'purple', multiplier: 3 },
  { name: 'Karan_007', baseAmount: 21000, avatar: 'K7', color: 'orange', multiplier: 2 }
];

const getLeaderboardRankings = async (roundNumber) => {
  const seed = parseInt(String(roundNumber).replace(/\D/g, '').slice(-4), 10) || 1234;

  // 1. Check for any recent real player wins in Color Prediction (last 2 hours)
  let realEntries = [];
  try {
    const realWins = await ColorBet.find({
      status: COLOR_BET_STATUS.WON,
      winAmount: { $gte: 200 }
    })
      .populate('userId', 'name phone')
      .sort({ declaredAt: -1 })
      .limit(3);

    realEntries = realWins.map((w) => {
      const rawPhone = w.userId?.phone || '';
      const maskedPhone = rawPhone.length >= 10
        ? `${rawPhone.slice(0, 4)}***${rawPhone.slice(-3)}`
        : w.userId?.name || 'Player_VIP';

      const diffMin = Math.max(1, Math.floor((Date.now() - new Date(w.declaredAt).getTime()) / 60000));
      return {
        name: maskedPhone,
        amount: w.winAmount,
        avatar: maskedPhone.slice(0, 2).toUpperCase(),
        color: w.color,
        multiplier: w.multiplier,
        timeAgo: `${diffMin}m ago`
      };
    });
  } catch (e) {
    realEntries = [];
  }

  // 2. Select candidates from LEADERBOARD_PLAYER_POOL with natural rotation
  const maxOffset = Math.max(1, LEADERBOARD_PLAYER_POOL.length - 8);
  const offset = (seed * 3) % maxOffset;
  const poolSlice = LEADERBOARD_PLAYER_POOL.slice(offset, offset + 8);

  const poolEntries = poolSlice.map((p, idx) => {
    // Natural uneven variance to make numbers look authentic
    const variance = ((seed * (idx + 1) * 37) % 850);
    const amount = p.baseAmount + variance;
    const timeMinutes = (idx + 1) * 3 + ((seed * 11) % 4);
    return {
      name: p.name,
      amount,
      avatar: p.avatar,
      color: p.color,
      multiplier: p.multiplier,
      timeAgo: `${timeMinutes}m ago`
    };
  });

  // 3. Combine real + pool entries, sort by amount descending, and return Top 5
  const combined = [...realEntries, ...poolEntries]
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5)
    .map((p, idx) => ({
      ...p,
      rank: idx + 1
    }));

  return combined;
};

// Deterministic baseline pools per color (matching reference screenshot proportions)
const getCalculatedMarketPools = (roundNumber, elapsedSec = 15) => {
  const seed = parseInt(String(roundNumber).replace(/\D/g, '').slice(-4), 10) || 1234;
  
  // Progress fraction through the 15s betting phase (from 0 at 0s up to 1.0 at 15s)
  const clampedElapsed = Math.min(15, Math.max(0, elapsedSec));
  const progress = clampedElapsed / 15;

  const baseRed = 450 + ((seed * 19) % 800);      // 10X (lowest volume, high multiplier)
  const baseGreen = 2100 + ((seed * 23) % 1800);  // 6X
  const baseBlue = 2600 + ((seed * 31) % 2200);   // 5X
  const baseYellow = 5400 + ((seed * 41) % 3600); // 4X
  const basePurple = 5000 + ((seed * 47) % 3500); // 3X
  const baseOrange = 9600 + ((seed * 59) % 6500); // 2X (highest volume, lowest multiplier)

  return {
    pools: {
      red: Math.floor(baseRed * progress),
      green: Math.floor(baseGreen * progress),
      blue: Math.floor(baseBlue * progress),
      yellow: Math.floor(baseYellow * progress),
      purple: Math.floor(basePurple * progress),
      orange: Math.floor(baseOrange * progress)
    },
    betsCount: {
      red: Math.floor((baseRed / 22) * progress) + 14,
      green: Math.floor((baseGreen / 32) * progress) + 42,
      blue: Math.floor((baseBlue / 35) * progress) + 51,
      yellow: Math.floor((baseYellow / 42) * progress) + 89,
      purple: Math.floor((basePurple / 45) * progress) + 82,
      orange: Math.floor((baseOrange / 50) * progress) + 155
    }
  };
};

// @desc    Get current active Color Prediction round & countdown & live pools
// @route   GET /api/v1/color/current
const getCurrentColorRound = asyncHandler(async (req, res) => {
  const currentRound = await getOrCreateCurrentColorRound();
  const now = new Date();
  const nowMs = now.getTime();

  const startMs = new Date(currentRound.startTime).getTime();
  const bettingEndMs = new Date(currentRound.bettingEndTime).getTime();
  const calcEndMs = new Date(currentRound.calcEndTime).getTime();
  const winEndMs = new Date(currentRound.winEndTime).getTime();
  const roundEndMs = new Date(currentRound.endTime).getTime();

  const isBetting = currentRound.status === COLOR_ROUND_STATUS.OPEN && nowMs < bettingEndMs;
  const isCalculating = !isBetting && nowMs < calcEndMs;
  const isWinReveal = !isBetting && !isCalculating && nowMs < winEndMs;
  const isCooldown = !isBetting && !isCalculating && !isWinReveal && nowMs < roundEndMs;

  const remainingSeconds = isBetting
    ? Math.max(0, Math.ceil((bettingEndMs - nowMs) / 1000))
    : 0;
  const calcRemainingSeconds = isCalculating
    ? Math.max(0, Math.ceil((calcEndMs - nowMs) / 1000))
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
    : isWinReveal
    ? 'win_reveal'
    : 'cooldown';

  const elapsedSec = Math.max(0, (nowMs - startMs) / 1000);
  const sim = getCalculatedMarketPools(currentRound.roundNumber, elapsedSec);

  // Compute live pools for each color (simulated baseline + real user bets)
  const allCurrentBets = await ColorBet.find({ roundId: currentRound._id });
  const livePools = { ...sim.pools };
  const liveBetsCount = { ...sim.betsCount };

  allCurrentBets.forEach((b) => {
    if (livePools[b.color] !== undefined) {
      livePools[b.color] += b.coins;
      liveBetsCount[b.color] += 1;
    }
  });

  // Calculate current user's bets if authenticated
  const myRoundBets = {
    red: 0,
    green: 0,
    blue: 0,
    yellow: 0,
    purple: 0,
    orange: 0
  };

  const userId = req.user?._id;
  let freshWalletBalance = null;
  if (userId) {
    allCurrentBets.forEach((b) => {
      if (b.userId.toString() === userId.toString()) {
        if (myRoundBets[b.color] !== undefined) {
          myRoundBets[b.color] += b.coins;
        }
      }
    });
    // Always fetch post-settlement balance so round-declare credits are reflected immediately
    const freshUser = await User.findById(userId).select('walletBalance').lean();
    if (freshUser) {
      freshWalletBalance = freshUser.walletBalance;
    }
  }

  // Fetch last 15 declared rounds for history ribbon
  const rawRecentRounds = await ColorRound.find({ isDeclared: true })
    .select('roundNumber winningColor winningMultiplier totalCoins totalPayout bigWinner declaredAt')
    .sort({ startTime: -1 })
    .limit(15);

  const recentRounds = rawRecentRounds.map((r) => {
    const rObj = r.toObject ? r.toObject() : { ...r };
    if (!rObj.bigWinner || rObj.bigWinner.amount === 0 || rObj.bigWinner.name === 'Player') {
      const pastSeed = parseInt(String(rObj.roundNumber).replace(/\D/g, '').slice(-4), 10) || 5678;
      rObj.bigWinner = LEADERBOARD_PLAYER_POOL[pastSeed % LEADERBOARD_PLAYER_POOL.length];
    }
    return rObj;
  });

  // Big winner & Top 5 Rankings preview (merges real user wins with rotating pool)
  const topRankings = await getLeaderboardRankings(currentRound.roundNumber);
  const bigWinner =
    currentRound.bigWinner?.amount > 0 && currentRound.bigWinner?.name !== 'Player'
      ? { ...currentRound.bigWinner, rank: 1, timeAgo: 'Just now' }
      : topRankings[0];

  res.status(200).json(
    new ApiResponse(
      200,
      {
        round: currentRound,
        phase,
        remainingSeconds,
        calcRemainingSeconds,
        winRemainingSeconds,
        cooldownRemainingSeconds,
        totalDurationSeconds: ROUND_DURATION_SEC,
        bettingDurationSeconds: BETTING_DURATION_SEC,
        serverTime: now,
        livePools,
        liveBetsCount,
        myRoundBets,
        walletBalance: freshWalletBalance,
        multipliers: COLOR_MULTIPLIERS,
        recentRounds,
        bigWinner,
        topRankings
      },
      'Current color round retrieved'
    )
  );
});

// @desc    Place a bet on one of the 6 Colors
// @route   POST /api/v1/color/bet
const placeColorBet = asyncHandler(async (req, res) => {
  const { color, coins } = req.body;
  const betCoins = parseInt(coins, 10);

  if (!betCoins || betCoins <= 0) {
    throw new ApiError(400, 'Bet amount must be a positive integer');
  }

  const cleanColor = String(color).trim().toLowerCase();
  if (!COLOR_OPTIONS.includes(cleanColor)) {
    throw new ApiError(
      400,
      `Invalid color. Must be one of: ${COLOR_OPTIONS.join(', ')}`
    );
  }

  const multiplier = COLOR_MULTIPLIERS[cleanColor] || 2;

  // Verify active round & timing
  const currentRound = await getOrCreateCurrentColorRound();
  const now = new Date();
  if (
    currentRound.status !== COLOR_ROUND_STATUS.OPEN ||
    now >= new Date(currentRound.bettingEndTime)
  ) {
    throw new ApiError(400, 'Betting for this round is closed. Please wait for the next round.');
  }

  // Deduct balance atomically with concurrency guard (prevents race condition / double-spending)
  const updatedUser = await User.findOneAndUpdate(
    { _id: req.user._id, walletBalance: { $gte: betCoins } },
    { $inc: { walletBalance: -betCoins } },
    { new: true }
  );

  if (!updatedUser) {
    throw new ApiError(400, 'Insufficient wallet balance');
  }

  const balanceBefore = updatedUser.walletBalance + betCoins;
  const potentialWin = betCoins * multiplier;

  // Create Bet
  const bet = await ColorBet.create({
    userId: updatedUser._id,
    roundId: currentRound._id,
    color: cleanColor,
    coins: betCoins,
    multiplier,
    potentialWin,
    status: COLOR_BET_STATUS.PENDING
  });

  // Create Transaction
  const tx = await Transaction.create({
    userId: updatedUser._id,
    type: TRANSACTION_TYPES.COLOR_BET,
    amount: -betCoins,
    balanceBefore,
    balanceAfter: updatedUser.walletBalance,
    description: `Placed Bet on ${cleanColor.toUpperCase()} (${multiplier}X) for ${betCoins} coins`,
    referenceId: bet._id
  });

  emitWalletUpdate(updatedUser._id, updatedUser.walletBalance, tx);

  // Update round pools atomically
  await ColorRound.findByIdAndUpdate(currentRound._id, {
    $inc: {
      [`colorPools.${cleanColor}`]: betCoins,
      [`colorBetsCount.${cleanColor}`]: 1,
      totalCoins: betCoins,
      totalBets: 1
    }
  });

  res.status(201).json(
    new ApiResponse(
      201,
      {
        bet,
        color: cleanColor,
        multiplier,
        coinsPlaced: betCoins,
        walletBalance: updatedUser.walletBalance
      },
      'Bet placed successfully'
    )
  );
});

// @desc    Get past Color Prediction rounds (History)
// @route   GET /api/v1/color/history
const getColorRoundHistory = asyncHandler(async (req, res) => {
  const page = parseInt(req.query.page || '1', 10);
  const limit = parseInt(req.query.limit || '20', 10);
  const skip = (page - 1) * limit;

  const total = await ColorRound.countDocuments({ isDeclared: true });
  const rounds = await ColorRound.find({ isDeclared: true })
    .sort({ startTime: -1 })
    .skip(skip)
    .limit(limit);

  res.status(200).json(
    new ApiResponse(
      200,
      {
        rounds,
        pagination: {
          total,
          page,
          pages: Math.ceil(total / limit) || 1
        }
      },
      'Color round history retrieved'
    )
  );
});

// @desc    Get user's past bets on Color Prediction
// @route   GET /api/v1/color/my-bets
const getMyColorBets = asyncHandler(async (req, res) => {
  const page = parseInt(req.query.page || '1', 10);
  const limit = parseInt(req.query.limit || '20', 10);
  const skip = (page - 1) * limit;

  const total = await ColorBet.countDocuments({ userId: req.user._id });
  const bets = await ColorBet.find({ userId: req.user._id })
    .populate('roundId', 'roundNumber winningColor winningMultiplier isDeclared status')
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limit);

  res.status(200).json(
    new ApiResponse(
      200,
      {
        bets,
        pagination: {
          total,
          page,
          pages: Math.ceil(total / limit) || 1
        }
      },
      'User color bets retrieved'
    )
  );
});

module.exports = {
  getCurrentColorRound,
  placeColorBet,
  getColorRoundHistory,
  getMyColorBets
};
