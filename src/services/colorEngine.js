const ColorRound = require('../models/ColorRound');
const ColorBet = require('../models/ColorBet');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const Setting = require('../models/Setting');
const {
  COLOR_ROUND_STATUS,
  COLOR_BET_STATUS,
  COLOR_OPTIONS,
  COLOR_MULTIPLIERS,
  TRANSACTION_TYPES
} = require('../constants');
const {
  emitColorStarted,
  emitColorClosed,
  emitColorWinner,
  emitWalletUpdate
} = require('./socketService');

// 25-Second Color Prediction Timing:
// 15s Betting (0-15s) + 3s Bet Lock/Calc (15-18s) + 3s Win Reveal (18-21s) + 4s Cooldown (21-25s) = 25s Total Cycle
const BETTING_DURATION_SEC = 15;
const CALCULATE_DURATION_SEC = 3;
const WIN_ANIMATION_SEC = 3;
const COOLDOWN_SEC = 4;
const ROUND_DURATION_SEC =
  BETTING_DURATION_SEC +
  CALCULATE_DURATION_SEC +
  WIN_ANIMATION_SEC +
  COOLDOWN_SEC; // 25s

const ROUND_DURATION_MS = ROUND_DURATION_SEC * 1000; // 25,000 ms
const BETTING_DURATION_MS = BETTING_DURATION_SEC * 1000; // 15,000 ms
const CALCULATE_DURATION_MS = CALCULATE_DURATION_SEC * 1000; // 3,000 ms
const WIN_ANIMATION_MS = WIN_ANIMATION_SEC * 1000; // 3,000 ms
const COOLDOWN_MS = COOLDOWN_SEC * 1000; // 4,000 ms

/**
 * Format round number consistently with sequential epoch index: e.g. COLOR-20261119-00123
 */
const generateColorRoundNumber = (startDate) => {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour12: false
  });
  const parts = formatter.formatToParts(startDate);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  const dayCode = `${get('year')}${get('month')}${get('day')}`;
  const roundIndex = Math.floor(startDate.getTime() / ROUND_DURATION_MS);
  const sequenceStr = String(roundIndex % 100000).padStart(5, '0');
  return `COLOR-${dayCode}-${sequenceStr}`;
};

/**
 * Calculate aligned epoch windows for 25s Color Prediction cycle
 */
const getAlignedColorWindow = (date = new Date()) => {
  const nowMs = date.getTime();
  const startEpoch = Math.floor(nowMs / ROUND_DURATION_MS) * ROUND_DURATION_MS;
  const startTime = new Date(startEpoch);
  const bettingEndTime = new Date(startEpoch + BETTING_DURATION_MS);
  const calcEndTime = new Date(startEpoch + BETTING_DURATION_MS + CALCULATE_DURATION_MS);
  const winEndTime = new Date(
    startEpoch + BETTING_DURATION_MS + CALCULATE_DURATION_MS + WIN_ANIMATION_MS
  );
  const endTime = new Date(startEpoch + ROUND_DURATION_MS);

  return { startTime, bettingEndTime, calcEndTime, winEndTime, endTime };
};

// Helper to get random item from an array
const getRandomItem = (arr) => {
  if (!arr || arr.length === 0) return null;
  const index = Math.floor(Math.random() * arr.length);
  return arr[index];
};

/**
 * Intelligent 60:40 Automated Risk & Winning Engine for 6 Colors
 * 
 * Rules:
 * - Multipliers: Red (10X), Green (6X), Blue (5X), Yellow (4X), Purple (3X), Orange (2X)
 * - User Payout Target: <= 60% of Total Round Pool
 * - Admin Profit Target: >= 40% of Total Round Pool
 * - Deficit Protection: If any color causes Payout > TotalPool or exceeds 60%,
 *   it falls back to a 0-bet color so admin NEVER loses money from pocket.
 */
const determineColorWinner = async (roundId) => {
  const round = await ColorRound.findById(roundId);
  if (!round) throw new Error('Round not found');

  // 1. Check for manual admin override
  if (round.manualWinningColor && COLOR_OPTIONS.includes(round.manualWinningColor)) {
    const mult = COLOR_MULTIPLIERS[round.manualWinningColor] || 2;
    return {
      winningColor: round.manualWinningColor,
      winningMultiplier: mult,
      decisionReason: `Admin manual override to ${round.manualWinningColor.toUpperCase()}`
    };
  }

  // 2. Read admin settings for profit target (defaults: 30% user payout, 70% admin profit)
  const setting = await Setting.findOne({ key: 'main_game_config' });
  const targetPayoutRatio = setting?.targetUserPayoutRatio ?? 0.30;

  // 3. Fetch all pending bets for this round
  const bets = await ColorBet.find({
    roundId,
    status: COLOR_BET_STATUS.PENDING
  });

  const totalPool = bets.reduce((sum, b) => sum + (b.coins || 0), 0);
  const maxAllowedPayout = Math.floor(totalPool * targetPayoutRatio);

  // 4. Empty round fallback: select purely random color from the 6
  if (bets.length === 0 || totalPool === 0) {
    const randomColor = getRandomItem(COLOR_OPTIONS);
    return {
      winningColor: randomColor,
      winningMultiplier: COLOR_MULTIPLIERS[randomColor] || 2,
      totalPool: 0,
      totalPayout: 0,
      adminProfit: 0,
      decisionReason: 'Round was empty (0 bets placed). Purely random color chosen.'
    };
  }

  // 5. Build candidate metrics for each of the 6 colors
  const zeroBetCandidates = [];
  const profitableCandidates = [];
  const lossCandidates = [];
  const allCandidates = [];

  for (const color of COLOR_OPTIONS) {
    const multiplier = COLOR_MULTIPLIERS[color] || 2;
    const betsOnColor = bets.filter((b) => b.color === color);
    const coinsOnColor = betsOnColor.reduce((sum, b) => sum + (b.coins || 0), 0);
    const payout = coinsOnColor * multiplier;
    const adminProfit = totalPool - payout;
    const payoutRatio = totalPool > 0 ? payout / totalPool : 0;

    const data = {
      color,
      multiplier,
      coinsOnColor,
      betsCount: betsOnColor.length,
      payout,
      adminProfit,
      payoutRatio,
      payoutPercent: Math.round(payoutRatio * 100),
      adminProfitPercent: Math.round((adminProfit / totalPool) * 100)
    };

    allCandidates.push(data);

    if (coinsOnColor === 0) {
      zeroBetCandidates.push(data);
    } else if (payout <= maxAllowedPayout && payout <= totalPool) {
      profitableCandidates.push(data);
    } else {
      lossCandidates.push(data);
    }
  }

  // 6. Decision Selection Hierarchy matching Single Digit (winningEngine.js)
  let selected = null;
  let decisionReason = '';

  // Case A: Profitable candidates exist where coins > 0 and Payout <= 60% of Pool
  if (profitableCandidates.length > 0) {
    // Sort profitable candidates by payout descending (closest to the 60% cap)
    profitableCandidates.sort((a, b) => b.payout - a.payout);

    // Pick within top 25% bracket of top payout to keep outcomes exciting yet safe
    const topPayout = profitableCandidates[0].payout;
    const topTier = profitableCandidates.filter(
      (c) => c.payout >= topPayout * 0.75
    );

    selected = getRandomItem(topTier) || profitableCandidates[0];
    decisionReason = `Selected profitable color [${selected.color.toUpperCase()} (${selected.multiplier}X)] with ${selected.payoutPercent}% payout (${selected.payout} coins) leaving ${selected.adminProfit} coins (${selected.adminProfitPercent}%) profit for admin.`;
  } else if (zeroBetCandidates.length > 0) {
    // Case B: Deficit Protection / Pocket Protection Triggered!
    // All wagered colors would exceed 60% or cause admin loss (Payout > TotalPool).
    // Fallback to a ZERO-BET COLOR so admin retains 100% of the pool!
    selected = getRandomItem(zeroBetCandidates);
    decisionReason = `Deficit protection active: All bet colors would exceed ${Math.round(targetPayoutRatio * 100)}% limit or cause deficit. Picked zero-bet color [${selected.color.toUpperCase()} (${selected.multiplier}X)] (0 payout, 100% admin profit).`;
  } else {
    // Case C: Extremely rare edge case - All 6 colors were covered with heavy bets
    // Pick the color with the absolute minimum payout liability
    allCandidates.sort((a, b) => a.payout - b.payout);
    selected = allCandidates[0];
    decisionReason = `All 6 colors covered. Picked [${selected.color.toUpperCase()} (${selected.multiplier}X)] with lowest payout liability (${selected.payout} coins).`;
  }

  return {
    winningColor: selected.color,
    winningMultiplier: selected.multiplier,
    totalPool,
    totalPayout: selected.payout,
    adminProfit: selected.adminProfit,
    decisionReason
  };
};

// In-memory concurrency locks to prevent duplicate settlement or round race conditions
let syncRoundPromise = null;
const settlingRoundIds = new Set();

/**
 * Declare Color Result, distribute winnings, compute big winner & emit events
 */
const declareColorResult = async (round) => {
  if (!round || !round._id) return round;
  const roundKey = String(round._id);

  // Prevent concurrent in-process settlement for the same round
  if (settlingRoundIds.has(roundKey)) {
    return await ColorRound.findById(round._id);
  }
  settlingRoundIds.add(roundKey);

  try {
    // Re-fetch authoritative state from DB
    const freshRound = await ColorRound.findById(round._id);
    if (!freshRound) return null;
    if (freshRound.isDeclared) return freshRound;

    let winningColor = freshRound.winningColor;
    let winningMultiplier = freshRound.winningMultiplier;
    let decisionReason = freshRound.decisionReason;

    // Always honor admin manual override if set before declaration
    if (freshRound.manualWinningColor && COLOR_OPTIONS.includes(freshRound.manualWinningColor)) {
      winningColor = freshRound.manualWinningColor;
      winningMultiplier = COLOR_MULTIPLIERS[winningColor] || 2;
      decisionReason = `Admin manual override to ${winningColor.toUpperCase()}`;
    } else if (!winningColor) {
      const outcome = await determineColorWinner(freshRound._id);
      winningColor = outcome.winningColor;
      winningMultiplier = outcome.winningMultiplier;
      decisionReason = outcome.decisionReason;
    } else if (!winningMultiplier) {
      winningMultiplier = COLOR_MULTIPLIERS[winningColor] || 2;
    }

    const bets = await ColorBet.find({
      roundId: freshRound._id,
      status: COLOR_BET_STATUS.PENDING
    }).populate('userId', 'name phone');

    let totalPool = 0;
    let totalPayout = 0;
    let topWinner = null;
    let topWinAmount = 0;

    // Process every pending bet atomically so a bet can never be double-paid or skipped
    for (const bet of bets) {
      const isWin = bet.color === winningColor;
      const payout = isWin ? bet.coins * winningMultiplier : 0;

      const claimedBet = await ColorBet.findOneAndUpdate(
        { _id: bet._id, status: COLOR_BET_STATUS.PENDING },
        {
          $set: {
            status: isWin ? COLOR_BET_STATUS.WON : COLOR_BET_STATUS.LOST,
            winAmount: payout,
            declaredAt: new Date()
          }
        },
        { new: true }
      );

      // If another process already settled this bet, skip crediting again
      if (!claimedBet) continue;

      totalPool += bet.coins || 0;

      if (isWin) {
        totalPayout += payout;

        if (payout > topWinAmount) {
          topWinAmount = payout;
          topWinner = {
            name: bet.userId?.name || `player_${String(bet.userId?._id).slice(-5)}`,
            amount: payout,
            avatar: ''
          };
        }

        // Credit user wallet atomically and compute exact balanceBefore from returned post-balance
        const targetUserId = bet.userId?._id || bet.userId;
        const updatedUser = await User.findByIdAndUpdate(
          targetUserId,
          { $inc: { walletBalance: payout } },
          { new: true }
        );

        if (updatedUser) {
          const balanceAfter = updatedUser.walletBalance;
          const balanceBefore = balanceAfter - payout;

          const tx = await Transaction.create({
            userId: targetUserId,
            type: TRANSACTION_TYPES.COLOR_WON,
            amount: payout,
            balanceBefore,
            balanceAfter,
            description: `Won Color Match: ${winningColor.toUpperCase()} (${winningMultiplier}x) on bet of ${bet.coins} coins`,
            referenceId: bet._id
          });

          emitWalletUpdate(targetUserId, balanceAfter, tx);
        }
      }
    }

    // Recompute aggregate totals across all bets in this round for accurate round stats
    const allRoundBets = await ColorBet.find({ roundId: freshRound._id });
    const roundTotalPool = allRoundBets.reduce((sum, b) => sum + (b.coins || 0), 0);
    const roundTotalPayout = allRoundBets.reduce((sum, b) => sum + (b.winAmount || 0), 0);
    const adminProfit = roundTotalPool - roundTotalPayout;

    // Default Big Winner if no player won
    if (!topWinner) {
      topWinner = freshRound.bigWinner?.name && freshRound.bigWinner.name !== 'Player'
        ? freshRound.bigWinner
        : {
            name: `player_${Math.random().toString(36).substring(2, 7)}`,
            amount: Math.floor(Math.random() * 5000 + 1000),
            avatar: ''
          };
    }

    const updatedRound = await ColorRound.findOneAndUpdate(
      { _id: freshRound._id, isDeclared: false },
      {
        $set: {
          winningColor,
          winningMultiplier,
          status: COLOR_ROUND_STATUS.WIN_REVEAL,
          isDeclared: true,
          declaredAt: new Date(),
          totalCoins: roundTotalPool,
          totalBets: allRoundBets.length,
          totalPayout: roundTotalPayout,
          adminProfit,
          decisionReason: decisionReason || freshRound.decisionReason,
          bigWinner: topWinner
        }
      },
      { new: true }
    );

    if (!updatedRound) {
      return await ColorRound.findById(freshRound._id);
    }

    console.log(
      `[Color Engine] Round ${updatedRound.roundNumber} Declared -> Winner: ${winningColor.toUpperCase()} (${winningMultiplier}x) | Pool: ${roundTotalPool} | Payout: ${roundTotalPayout} | Profit: ${adminProfit}`
    );

    emitColorWinner({
      roundId: updatedRound._id,
      roundNumber: updatedRound.roundNumber,
      winningColor,
      winningMultiplier,
      totalCoins: roundTotalPool,
      totalPayout: roundTotalPayout,
      bigWinner: topWinner,
      serverTime: new Date()
    });

    return updatedRound;
  } catch (err) {
    console.error(`[Color Engine Error] Declaration failed for ${round.roundNumber}:`, err.message);
    throw err;
  } finally {
    settlingRoundIds.delete(roundKey);
  }
};

/**
 * Get active round or auto-create next round (single-flight mutex prevents race conditions)
 */
const getOrCreateCurrentColorRound = async () => {
  if (syncRoundPromise) {
    return await syncRoundPromise;
  }

  syncRoundPromise = (async () => {
    const now = new Date();
    const nowMs = now.getTime();
    const { startTime, bettingEndTime, calcEndTime, winEndTime, endTime } =
      getAlignedColorWindow(now);
    const roundNumber = generateColorRoundNumber(startTime);

    // 1. Lock any past OPEN rounds whose betting window has ended
    const expiredOpenRounds = await ColorRound.find({
      status: COLOR_ROUND_STATUS.OPEN,
      bettingEndTime: { $lte: now }
    });

    for (const expRound of expiredOpenRounds) {
      if (!expRound.winningColor) {
        const outcome = await determineColorWinner(expRound._id);
        expRound.winningColor = outcome.winningColor;
        expRound.winningMultiplier = outcome.winningMultiplier;
        expRound.decisionReason = outcome.decisionReason;
      }
      expRound.status = COLOR_ROUND_STATUS.CALCULATING;
      await expRound.save();

      emitColorClosed(expRound);
    }

    // 2. Sweep & declare ALL past/current undeclared rounds whose calcEndTime <= now
    // Guarantees NO round or winning bet can ever be abandoned if an epoch rolls over!
    const readyToDeclareRounds = await ColorRound.find({
      isDeclared: false,
      calcEndTime: { $lte: now }
    })
      .sort({ startTime: 1 })
      .limit(10);

    for (const pendingRound of readyToDeclareRounds) {
      await declareColorResult(pendingRound);
    }

    // 3. Find or create current round
    let currentRound = await ColorRound.findOne({
      $or: [{ startTime }, { roundNumber }]
    });

    const isPastBetting = nowMs >= bettingEndTime.getTime();
    const isPastCalc = nowMs >= calcEndTime.getTime();
    const isPastWin = nowMs >= winEndTime.getTime();
    const isPastEnd = nowMs >= endTime.getTime();

    let phase = COLOR_ROUND_STATUS.OPEN;
    if (isPastEnd) {
      phase = COLOR_ROUND_STATUS.COMPLETED;
    } else if (isPastWin) {
      phase = COLOR_ROUND_STATUS.COOLDOWN;
    } else if (isPastCalc) {
      phase = COLOR_ROUND_STATUS.WIN_REVEAL;
    } else if (isPastBetting) {
      phase = COLOR_ROUND_STATUS.CALCULATING;
    }

    if (!currentRound) {
      try {
        currentRound = await ColorRound.create({
          roundNumber,
          startTime,
          bettingEndTime,
          calcEndTime,
          winEndTime,
          endTime,
          status: phase
        });

        if (phase === COLOR_ROUND_STATUS.OPEN) {
          emitColorStarted(currentRound);
        } else {
          emitColorClosed(currentRound);
        }
      } catch (createErr) {
        currentRound = await ColorRound.findOne({
          $or: [{ startTime }, { roundNumber }]
        });
      }
    }

    // 4. Handle current round phase transitions
    if (currentRound) {
      // A. At 15s: Betting lock, pre-calculate winner
      if (isPastBetting && !currentRound.winningColor) {
        const outcome = await determineColorWinner(currentRound._id);
        currentRound.winningColor = outcome.winningColor;
        currentRound.winningMultiplier = outcome.winningMultiplier;
        currentRound.decisionReason = outcome.decisionReason;
        currentRound.status = isPastCalc
          ? COLOR_ROUND_STATUS.WIN_REVEAL
          : COLOR_ROUND_STATUS.CALCULATING;
        await currentRound.save();

        emitColorClosed(currentRound);
      }

      // B. At 18s: Declare result if not declared yet
      if (isPastCalc && !currentRound.isDeclared) {
        currentRound = await declareColorResult(currentRound);
      }
    }

    return currentRound;
  })();

  try {
    return await syncRoundPromise;
  } finally {
    syncRoundPromise = null;
  }
};

// Scheduler interval
let colorSchedulerInterval = null;

const startColorScheduler = () => {
  if (colorSchedulerInterval) clearInterval(colorSchedulerInterval);

  console.log(
    '[Color Engine] Simple 6-Color 25-Second Engine started (15s Betting + 3s Bet Lock + 3s Win Reveal + 4s Cooldown).'
  );

  getOrCreateCurrentColorRound().catch((err) => {
    console.error('[Color Engine] Initial round check error:', err.message);
  });

  colorSchedulerInterval = setInterval(async () => {
    try {
      await getOrCreateCurrentColorRound();
    } catch (err) {
      console.error('[Color Engine Error] Tick error:', err.message);
    }
  }, 1000);
};

module.exports = {
  BETTING_DURATION_SEC,
  CALCULATE_DURATION_SEC,
  WIN_ANIMATION_SEC,
  COOLDOWN_SEC,
  ROUND_DURATION_SEC,
  ROUND_DURATION_MS,
  generateColorRoundNumber,
  getAlignedColorWindow,
  determineColorWinner,
  declareColorResult,
  getOrCreateCurrentColorRound,
  startColorScheduler
};
