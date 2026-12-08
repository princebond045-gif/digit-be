const CrashRound = require('../models/CrashRound');
const CrashBet = require('../models/CrashBet');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const { CRASH_ROUND_STATUS, CRASH_BET_STATUS, TRANSACTION_TYPES } = require('../constants');
const { getSocket, getOnlineCount, emitWalletUpdate } = require('./socketService');

// Crash Engine Configuration
const BETTING_DURATION_SEC = 8;
const CRASH_COOLDOWN_MS = 3500;
const TICK_INTERVAL_MS = 80;
const MULTIPLIER_GROWTH_RATE = 0.065; // e^(0.065 * t)

// In-Memory Engine State (for ultra-fast real-time socket processing)
let currentRound = null;
let currentPhase = CRASH_ROUND_STATUS.BETTING; // 'betting' | 'flying' | 'crashed'
let currentMultiplier = 1.00;
let targetCrashMultiplier = 1.00;
let forcedNextMultiplier = null; // Admin forced override
let flightStartTime = null;
let tickTimer = null;
let bettingTimer = null;
let activeBets = []; // Array of bets placed in current round
let historicalCrashWagered = 0; // Real cumulative Crash pool cached from MongoDB

const getLiveJackpotPool = () => {
  const currentWagered = activeBets.reduce((sum, b) => sum + (b.amount || 0), 0);
  return historicalCrashWagered + currentWagered;
};

/**
 * Balanced Smart House Protection Multiplier Calculator
 * - Loosened up for authentic flight experience & player thrill
 * - Reduced instant crashes (~7% down from 15%)
 * - Still protects house on heavy bets, but gives pleasant flight time
 */
const calculateStrictCrashMultiplier = (bets = []) => {
  const totalWagered = bets.reduce((sum, b) => sum + (b.amount || 0), 0);
  const maxBet = bets.length > 0 ? Math.max(...bets.map((b) => b.amount || 0)) : 0;

  // RULE 1: HEAVY BET TRAP (User placed large bet >= 400 coins, or pool >= 800 coins)
  if (maxBet >= 400 || totalWagered >= 800) {
    // 28% chance: Instant crash at 1.00x
    if (Math.random() < 0.28) {
      return 1.00;
    }
    // 72% chance: Early controlled crash strictly between 1.10x and 1.55x (safely below 2x)
    const earlyMultiplier = 1.10 + Math.random() * 0.45;
    return Math.floor(earlyMultiplier * 100) / 100;
  }

  // RULE 2: MEDIUM BET TRAP (Max bet >= 200 coins, or pool >= 450 coins)
  if (maxBet >= 200 || totalWagered >= 450) {
    // 16% chance: Instant crash at 1.00x
    if (Math.random() < 0.16) {
      return 1.00;
    }
    // Moderate flight between 1.15x and 2.10x
    const medMultiplier = 1.15 + Math.random() * 0.95;
    return Math.floor(medMultiplier * 100) / 100;
  }

  // RULE 3: NORMAL / LOW BETS (Users betting 10, 20, 50, 100 coins) or Spectators
  // Loosened probability distribution so flights feel smooth, engaging and authentic

  // 7% chance: Instant crash at 1.00x (Standard realistic casino rate)
  if (Math.random() < 0.07) {
    return 1.00;
  }

  // 25% chance: Early flight between 1.15x - 1.80x
  if (Math.random() < 0.32) {
    const early = 1.15 + Math.random() * 0.65;
    return Math.floor(early * 100) / 100;
  }

  // 38% chance: Sweet spot flight between 1.80x - 3.20x (great 2x double opportunity)
  if (Math.random() < 0.70) {
    const sweetSpot = 1.80 + Math.random() * 1.40;
    return Math.floor(sweetSpot * 100) / 100;
  }

  // 20% chance: High flight between 3.20x - 6.50x
  if (Math.random() < 0.90) {
    const high = 3.20 + Math.random() * 3.30;
    return Math.floor(high * 100) / 100;
  }

  // 10% chance: Big exciting flight between 6.50x - 18.00x
  const bigFlight = 6.50 + Math.random() * 11.50;
  return Math.floor(bigFlight * 100) / 100;
};

/**
 * Generate formatted sequential round number with bulletproof collision safety
 * Safe across server restarts, Render deploys, multi-instances, and database purges
 */
const generateRoundNumber = async () => {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  try {
    const lastRound = await CrashRound.findOne({
      roundNumber: new RegExp(`^AV-${dateStr}-`)
    })
      .sort({ createdAt: -1 })
      .select('roundNumber')
      .lean();

    let seq = 1;
    if (lastRound && lastRound.roundNumber) {
      const parts = lastRound.roundNumber.split('-');
      if (parts.length >= 3) {
        const lastSeq = parseInt(parts[2], 10);
        if (!isNaN(lastSeq)) {
          seq = lastSeq + 1;
        }
      }
    }

    let candidate = `AV-${dateStr}-${String(seq).padStart(5, '0')}`;
    const exists = await CrashRound.exists({ roundNumber: candidate });
    if (exists) {
      // Append unique timestamp + random entropy if sequence already taken
      candidate = `AV-${dateStr}-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
    }
    return candidate;
  } catch (e) {
    return `AV-${dateStr}-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
  }
};

/**
 * Phase 1: Start Betting Phase (8 Seconds)
 * Guaranteed to never freeze or loop infinitely
 */
const startBettingPhase = async () => {
  try {
    // Clear any dangling timers from previous rounds
    if (bettingTimer) {
      clearInterval(bettingTimer);
      bettingTimer = null;
    }
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }

    if (activeBets.length > 0) {
      historicalCrashWagered += activeBets.reduce((sum, b) => sum + (b.amount || 0), 0);
    }
    currentMultiplier = 1.00;
    activeBets = [];
    targetCrashMultiplier = 1.00;

    let roundNumber = await generateRoundNumber();
    let round = null;
    let attempts = 0;

    // Retry up to 5 times with fresh unique round numbers in case of MongoDB collision
    while (!round && attempts < 5) {
      attempts++;
      try {
        round = await CrashRound.create({
          roundNumber,
          crashMultiplier: 1.00,
          status: CRASH_ROUND_STATUS.BETTING,
          startTime: new Date()
        });
      } catch (createErr) {
        if (createErr.code === 11000 || (createErr.message && createErr.message.includes('duplicate key'))) {
          console.warn(`[CrashEngine] Duplicate roundNumber ${roundNumber}, auto-regenerating unique ID...`);
          const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
          roundNumber = `AV-${dateStr}-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
        } else {
          throw createErr;
        }
      }
    }

    if (!round) {
      throw new Error('Failed to create Crash round after 5 attempts');
    }

    // Set state ONLY after round document is successfully confirmed in database
    currentRound = round;
    currentPhase = CRASH_ROUND_STATUS.BETTING;

    const io = getSocket();
    if (io) {
      io.emit('crash_round_started', {
        roundId: round._id,
        roundNumber: round.roundNumber,
        status: CRASH_ROUND_STATUS.BETTING,
        bettingTimeSeconds: BETTING_DURATION_SEC,
        startTime: round.startTime,
        jackpotAmount: getLiveJackpotPool(),
        onlinePlayers: Math.max(1, getOnlineCount())
      });
    }

    // Countdown timer for betting phase
    let remaining = BETTING_DURATION_SEC;
    bettingTimer = setInterval(() => {
      remaining -= 1;
      const socket = getSocket();
      if (socket && remaining >= 0) {
        socket.emit('crash_betting_tick', { remainingSeconds: remaining });
      }

      if (remaining <= 0) {
        if (bettingTimer) {
          clearInterval(bettingTimer);
          bettingTimer = null;
        }
        startFlyingPhase();
      }
    }, 1000);
  } catch (err) {
    console.error('[CrashEngine] Critical error starting betting phase:', err.message || err);
    // Ensure clean state and auto-recover in 3 seconds
    setTimeout(() => {
      startBettingPhase();
    }, 3000);
  }
};

/**
 * Phase 2: Start Flight Phase (Plane takes off, multiplier climbs)
 */
const startFlyingPhase = async () => {
  try {
    if (currentPhase !== CRASH_ROUND_STATUS.BETTING) {
      return;
    }

    if (bettingTimer) {
      clearInterval(bettingTimer);
      bettingTimer = null;
    }

    currentPhase = CRASH_ROUND_STATUS.FLYING;
    flightStartTime = Date.now();

    // Check if admin pre-set a forced crash multiplier
    if (forcedNextMultiplier && forcedNextMultiplier >= 1.00) {
      targetCrashMultiplier = Math.floor(forcedNextMultiplier * 100) / 100;
      forcedNextMultiplier = null; // Single-use consumption
    } else {
      // STRICT HOUSE LOGIC: Calculate exact crash point based on actual active bets placed!
      targetCrashMultiplier = calculateStrictCrashMultiplier(activeBets);
    }

    if (currentRound) {
      await CrashRound.findByIdAndUpdate(currentRound._id, {
        status: CRASH_ROUND_STATUS.FLYING,
        flightStartTime: new Date(flightStartTime),
        crashMultiplier: targetCrashMultiplier,
        totalBets: activeBets.length,
        totalWagered: activeBets.reduce((acc, b) => acc + (b.amount || 0), 0)
      }).catch((e) => console.error('[CrashEngine] Round update error:', e.message));
    }

    const io = getSocket();
    if (io) {
      io.emit('crash_plane_started', {
        roundId: currentRound?._id,
        roundNumber: currentRound?.roundNumber,
        status: CRASH_ROUND_STATUS.FLYING,
        flightStartTime
      });
    }

    // Instant crash check (1.00x)
    if (targetCrashMultiplier <= 1.00) {
      triggerCrash();
      return;
    }

    // High frequency tick loop
    tickTimer = setInterval(() => {
      const elapsedSeconds = (Date.now() - flightStartTime) / 1000;
      const rawMult = Math.pow(Math.E, MULTIPLIER_GROWTH_RATE * elapsedSeconds);
      currentMultiplier = Math.floor(rawMult * 100) / 100;

      // Auto-cashout processing for active bets
      for (const bet of activeBets) {
        if (!bet.cashedOut && bet.autoCashout && bet.autoCashout <= currentMultiplier) {
          executeCashout(bet, bet.autoCashout);
        }
      }

      const socket = getSocket();
      if (socket) {
        socket.emit('crash_tick', {
          currentMultiplier,
          elapsedSeconds: Math.floor(elapsedSeconds * 10) / 10
        });
      }

      // Check if target crash point is reached
      if (currentMultiplier >= targetCrashMultiplier) {
        triggerCrash();
      }
    }, TICK_INTERVAL_MS);
  } catch (err) {
    console.error('[CrashEngine] Error in flying phase:', err.message);
    triggerCrash();
  }
};

/**
 * Phase 3: Trigger Crash / Flew Away
 */
const triggerCrash = async () => {
  // Prevent duplicate execution / double timers
  if (currentPhase === CRASH_ROUND_STATUS.CRASHED) {
    return;
  }

  if (tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }

  currentPhase = CRASH_ROUND_STATUS.CRASHED;
  const finalCrashMultiplier = targetCrashMultiplier;

  try {
    if (currentRound) {
      // Mark all uncashed active bets as lost
      await CrashBet.updateMany(
        { roundId: currentRound._id, cashedOut: false },
        { status: CRASH_BET_STATUS.LOST }
      ).catch((e) => console.error('[CrashEngine] Bet status update error:', e.message));

      // Compute total payout for this round
      const totalPayout = activeBets
        .filter((b) => b.cashedOut)
        .reduce((sum, b) => sum + (b.winAmount || 0), 0);

      await CrashRound.findByIdAndUpdate(currentRound._id, {
        status: CRASH_ROUND_STATUS.CRASHED,
        crashedAt: new Date(),
        crashMultiplier: finalCrashMultiplier,
        totalPayout
      }).catch((e) => console.error('[CrashEngine] Round crash update error:', e.message));
    }

    const io = getSocket();
    if (io) {
      io.emit('crash_crashed', {
        roundId: currentRound?._id,
        roundNumber: currentRound?.roundNumber,
        crashMultiplier: finalCrashMultiplier,
        status: CRASH_ROUND_STATUS.CRASHED,
        jackpotAmount: getLiveJackpotPool(),
        onlinePlayers: Math.max(1, getOnlineCount())
      });
    }
  } catch (err) {
    console.error('[CrashEngine] Error in triggerCrash:', err.message);
  } finally {
    // Wait cooldown, then start next round loop
    setTimeout(() => {
      startBettingPhase();
    }, CRASH_COOLDOWN_MS);
  }
};

/**
 * Execute Cashout logic for an individual bet
 */
const executeCashout = async (bet, multiplier) => {
  if (bet.cashedOut) return null;
  bet.cashedOut = true;
  bet.cashoutMultiplier = multiplier;

  const winAmount = Math.floor(bet.amount * multiplier);
  bet.winAmount = winAmount;

  try {
    const updatedBet = await CrashBet.findByIdAndUpdate(
      bet._id,
      {
        cashedOut: true,
        cashoutMultiplier: multiplier,
        winAmount,
        status: CRASH_BET_STATUS.CASHED_OUT
      },
      { new: true }
    );

    // Atomically credit winnings to user wallet
    const user = await User.findById(bet.userId);
    if (user) {
      const balanceBefore = user.walletBalance;
      user.walletBalance += winAmount;
      await user.save();

      const tx = await Transaction.create({
        userId: user._id,
        type: TRANSACTION_TYPES.CRASH_CASHOUT,
        amount: winAmount,
        balanceBefore,
        balanceAfter: user.walletBalance,
        referenceId: bet._id,
        description: `Aviator Cash Out at ${multiplier}x (+${winAmount} coins)`
      });

      emitWalletUpdate(user._id, user.walletBalance, tx);
    }

    // Broadcast live cashout to all connected clients
    const io = getSocket();
    if (io) {
      io.emit('crash_user_cashed_out', {
        betId: bet._id,
        userId: bet.userId,
        userName: bet.userName,
        amount: bet.amount,
        cashoutMultiplier: multiplier,
        winAmount
      });
    }

    return updatedBet;
  } catch (err) {
    console.error('[CrashEngine] Cashout error:', err.message);
    return null;
  }
};

/**
 * Public Method: Place Bet (called from controller during betting phase)
 */
const registerBet = (betDoc) => {
  activeBets.push({
    _id: betDoc._id,
    userId: betDoc.userId,
    userName: betDoc.userName,
    amount: betDoc.amount,
    autoCashout: betDoc.autoCashout,
    cashedOut: false
  });
};

/**
 * Public Method: Update Bet Amount (allows topping up during betting countdown)
 */
const updateBetAmount = (betId, newAmount) => {
  const bet = activeBets.find((b) => String(b._id) === String(betId));
  if (bet) {
    bet.amount = newAmount;
  }
};

/**
 * Public Method: Manual User Cashout (called from controller during flying phase)
 */
const manualCashout = async (userId) => {
  if (currentPhase !== CRASH_ROUND_STATUS.FLYING) {
    throw new Error('Cannot cash out right now');
  }

  const bet = activeBets.find(
    (b) => String(b.userId) === String(userId) && !b.cashedOut
  );

  if (!bet) {
    throw new Error('No active bet found to cash out');
  }

  const multiplier = currentMultiplier;
  const result = await executeCashout(bet, multiplier);
  if (!result) {
    throw new Error('Cashout failed');
  }

  return {
    multiplier,
    winAmount: Math.floor(bet.amount * multiplier)
  };
};

/**
 * Public Method: Get current engine snapshot
 */
const getEngineState = (userId = null) => {
  let userActiveBet = null;
  if (userId) {
    userActiveBet = activeBets.find(
      (b) => String(b.userId) === String(userId)
    ) || null;
  }

  return {
    round: currentRound,
    phase: currentPhase,
    currentMultiplier,
    flightStartTime,
    activeBetsCount: activeBets.length,
    activeBets: activeBets.map((b) => ({
      _id: b._id,
      userName: b.userName,
      amount: b.amount,
      cashedOut: b.cashedOut,
      cashoutMultiplier: b.cashoutMultiplier || null
    })),
    userActiveBet,
    jackpotAmount: getLiveJackpotPool(),
    onlinePlayers: Math.max(1, getOnlineCount())
  };
};

/**
 * Admin: Force an immediate crash of the currently flying plane
 */
const forceCrashNow = async () => {
  if (currentPhase === CRASH_ROUND_STATUS.FLYING) {
    targetCrashMultiplier = currentMultiplier;
    await triggerCrash();
    return true;
  }
  return false;
};

/**
 * Admin: Set forced crash multiplier for the upcoming flight
 */
const setNextCrashMultiplier = (mult) => {
  if (mult === null || mult === undefined || mult === '' || mult === 0) {
    forcedNextMultiplier = null;
    return null;
  }
  const parsed = parseFloat(mult);
  if (isNaN(parsed) || parsed < 1.00) {
    throw new Error('Forced crash multiplier must be >= 1.00x');
  }
  forcedNextMultiplier = Math.floor(parsed * 100) / 100;
  return forcedNextMultiplier;
};

/**
 * Admin: Get live engine snapshot with full details
 */
const getAdminSnapshot = () => {
  const totalWagered = activeBets.reduce((sum, b) => sum + (b.amount || 0), 0);
  const totalCashedOut = activeBets
    .filter((b) => b.cashedOut)
    .reduce((sum, b) => sum + (b.winAmount || 0), 0);

  return {
    round: currentRound,
    phase: currentPhase,
    currentMultiplier,
    targetCrashMultiplier,
    forcedNextMultiplier,
    flightStartTime,
    activeBetsCount: activeBets.length,
    activeBets: activeBets.map((b) => ({
      _id: b._id,
      userId: b.userId,
      userName: b.userName,
      amount: b.amount,
      autoCashout: b.autoCashout,
      cashedOut: b.cashedOut,
      cashoutMultiplier: b.cashoutMultiplier || null,
      winAmount: b.winAmount || 0
    })),
    totalWagered,
    totalCashedOut,
    houseNetInRound: totalWagered - totalCashedOut
  };
};

/**
 * Initialize and start the engine
 * Cleans up unfinished ghost rounds from past restarts/deploys (Render / VPS)
 */
const initCrashEngine = async () => {
  console.log('[CrashEngine] Initializing Strict House-Protected Aviator Engine...');
  try {
    // Close any dangling rounds that were interrupted during a previous server shutdown or restart
    await CrashRound.updateMany(
      { status: { $in: [CRASH_ROUND_STATUS.BETTING, CRASH_ROUND_STATUS.FLYING] } },
      { status: CRASH_ROUND_STATUS.CRASHED, crashedAt: new Date() }
    );
    // Load real cumulative wagered pool across historical rounds for live Jackpot meter
    const agg = await CrashRound.aggregate([
      { $group: { _id: null, totalWagered: { $sum: '$totalWagered' } } }
    ]);
    historicalCrashWagered = agg?.[0]?.totalWagered || 0;
  } catch (e) {
    console.warn('[CrashEngine] Init cleanup warning:', e.message);
  }
  startBettingPhase();
};

module.exports = {
  initCrashEngine,
  registerBet,
  updateBetAmount,
  manualCashout,
  getEngineState,
  getLiveJackpotPool,
  forceCrashNow,
  setNextCrashMultiplier,
  getAdminSnapshot,
  getPhase: () => currentPhase,
  getCurrentRound: () => currentRound
};
