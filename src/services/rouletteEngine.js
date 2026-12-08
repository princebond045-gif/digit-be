const RouletteRound = require('../models/RouletteRound');
const RouletteBet = require('../models/RouletteBet');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const Setting = require('../models/Setting');
const {
  ROULETTE_ROUND_STATUS,
  ROULETTE_BET_STATUS,
  TRANSACTION_TYPES
} = require('../constants');
const {
  emitRouletteStarted,
  emitRouletteClosed,
  emitRouletteSpin,
  emitRouletteWinner,
  emitWalletUpdate
} = require('./socketService');

// 30-Second European Roulette Timing (in seconds)
// 10s Betting (0-10s) + 3s Bet Lock/Calc (10-13s) + 10s Wheel Spin (13-23s) + 3s Win Reveal (23-26s) + 4s Cooldown (26-30s) = 30s Total Cycle
const BETTING_DURATION_SEC = 10;
const CALCULATE_DURATION_SEC = 3; // 3s Bet Lock & Calculation Window (10-13s)
const SPIN_DURATION_SEC = 10;     // 10s Wheel Spin (13-23s)
const WIN_ANIMATION_SEC = 3;      // 3s Winner Payout & Celebration (23-26s)
const COOLDOWN_SEC = 4;           // 4s Cooldown to next round (26-30s)
const ROUND_DURATION_SEC =
  BETTING_DURATION_SEC +
  CALCULATE_DURATION_SEC +
  SPIN_DURATION_SEC +
  WIN_ANIMATION_SEC +
  COOLDOWN_SEC; // 30s

const ROUND_DURATION_MS = ROUND_DURATION_SEC * 1000; // 30,000 ms
const BETTING_DURATION_MS = BETTING_DURATION_SEC * 1000; // 10,000 ms
const CALCULATE_DURATION_MS = CALCULATE_DURATION_SEC * 1000; // 3,000 ms
const SPIN_DURATION_MS = SPIN_DURATION_SEC * 1000; // 10,000 ms
const WIN_ANIMATION_MS = WIN_ANIMATION_SEC * 1000; // 3,000 ms
const COOLDOWN_MS = COOLDOWN_SEC * 1000; // 4,000 ms

// European Roulette Red Numbers
const RED_NUMBERS = new Set([
  1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36
]);

const getPocketColor = (num) => {
  if (num === 0) return 'green';
  return RED_NUMBERS.has(num) ? 'red' : 'black';
};

// Sequential Roulette Round Code (e.g. ROULETTE-20261113-00124)
const generateRouletteRoundNumber = (startDate) => {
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
  return `ROULETTE-${dayCode}-${sequenceStr}`;
};

// Calculate aligned epoch windows for Roulette
const getAlignedRouletteWindow = (date = new Date()) => {
  const nowMs = date.getTime();
  const startEpoch = Math.floor(nowMs / ROUND_DURATION_MS) * ROUND_DURATION_MS;
  const startTime = new Date(startEpoch);
  const bettingEndTime = new Date(startEpoch + BETTING_DURATION_MS);
  const spinStartTime = new Date(startEpoch + BETTING_DURATION_MS + CALCULATE_DURATION_MS);
  const spinEndTime = new Date(
    startEpoch + BETTING_DURATION_MS + CALCULATE_DURATION_MS + SPIN_DURATION_MS
  );
  const winEndTime = new Date(
    startEpoch +
      BETTING_DURATION_MS +
      CALCULATE_DURATION_MS +
      SPIN_DURATION_MS +
      WIN_ANIMATION_MS
  );
  const endTime = new Date(startEpoch + ROUND_DURATION_MS);

  return {
    startTime,
    bettingEndTime,
    spinStartTime,
    spinEndTime,
    winEndTime,
    endTime
  };
};

/**
 * Intelligent 60:40 Automated Risk & Winning Determination for European Roulette (0-36)
 *
 * Rules:
 * - Straight-up win pays 36x
 * - Target User Payout: <= 60% of total coins wagered
 * - House Profit: >= 40%
 * - Zero Deficit: If all betted numbers breach 60% payout, select a zero-bet or minimum payout number.
 */
const determineRouletteWinner = async (roundId) => {
  const bets = await RouletteBet.find({
    roundId,
    status: ROULETTE_BET_STATUS.PENDING
  });

  const totalPool = bets.reduce((sum, b) => sum + b.coins, 0);

  // 1. Empty Round: Zero bets placed -> Pick random pocket 0-36
  if (totalPool === 0 || bets.length === 0) {
    const randomNum = Math.floor(Math.random() * 37); // 0..36
    return {
      winningNumber: randomNum,
      winningColor: getPocketColor(randomNum),
      totalPool: 0,
      totalPayout: 0,
      adminProfit: 0,
      decisionReason: 'Round was empty (0 bets placed). Purely random pocket.'
    };
  }

  // 2. Check for Admin Manual Override on this round
  const roundDoc = await RouletteRound.findById(roundId);
  if (
    roundDoc &&
    roundDoc.manualWinningNumber !== null &&
    roundDoc.manualWinningNumber !== undefined &&
    roundDoc.manualWinningNumber >= 0 &&
    roundDoc.manualWinningNumber <= 36
  ) {
    const manualNum = Number(roundDoc.manualWinningNumber);
    let winningCoins = 0;
    for (const b of bets) {
      if (b.number === manualNum) winningCoins += b.coins;
    }
    const totalPayout = winningCoins * 36;
    const adminProfit = totalPool - totalPayout;

    return {
      winningNumber: manualNum,
      winningColor: getPocketColor(manualNum),
      totalPool,
      totalPayout,
      adminProfit,
      decisionReason: `Admin manual override: winning pocket ${manualNum} enforced by admin.`
    };
  }

  // 3. Map pool by number (0 to 36)
  const numberCoins = {};
  for (let i = 0; i <= 36; i++) {
    numberCoins[i] = 0;
  }
  for (const b of bets) {
    if (numberCoins[b.number] !== undefined) {
      numberCoins[b.number] += b.coins;
    }
  }

  // Read target payout ratio from admin settings (default: 0.30 for 30:70 profit split)
  const setting = await Setting.findOne({ key: 'main_game_config' });
  const targetPayoutRatio = setting?.targetUserPayoutRatio ?? 0.30;
  const maxAllowedPayout = Math.floor(totalPool * targetPayoutRatio);

  // Analyze each number's payout
  const candidates = [];
  const zeroBetNumbers = [];

  for (let i = 0; i <= 36; i++) {
    const wageredOnThisNum = numberCoins[i];
    const payout = wageredOnThisNum * 36;
    const profit = totalPool - payout;
    const payoutRatio = totalPool > 0 ? payout / totalPool : 0;

    if (wageredOnThisNum === 0) {
      zeroBetNumbers.push(i);
    }

    candidates.push({
      number: i,
      wageredOnThisNum,
      payout,
      profit,
      payoutRatio
    });
  }

  // Find candidate numbers with bets that stay strictly <= maxAllowedPayout (admin profit >= 40%)
  const safeBettedCandidates = candidates.filter(
    (c) => c.wageredOnThisNum > 0 && c.payout <= maxAllowedPayout && c.payout <= totalPool
  );

  let chosenNumber = null;
  let reason = '';

  if (safeBettedCandidates.length > 0) {
    // Sort safe candidates by payout descending
    safeBettedCandidates.sort((a, b) => b.payout - a.payout);

    // Consider numbers near top payout bracket for unpredictability
    const topPayout = safeBettedCandidates[0].payout;
    const topTier = safeBettedCandidates.filter((c) => c.payout >= topPayout * 0.75);

    const selected = topTier[Math.floor(Math.random() * topTier.length)] || safeBettedCandidates[0];
    chosenNumber = selected.number;
    reason = `Selected profitable number ${chosenNumber} with safe payout of ${selected.payout} coins (${Math.round((selected.payout / totalPool) * 100)}% <= ${Math.round(targetPayoutRatio * 100)}% cap, admin profit: ${selected.profit} coins).`;
  } else {
    // Pocket protection triggered (No betted number satisfies <= 60% ratio)
    if (zeroBetNumbers.length > 0) {
      // Pick random zero-bet number: Admin pays 0 payout, makes 100% house profit!
      const randomIndex = Math.floor(Math.random() * zeroBetNumbers.length);
      chosenNumber = zeroBetNumbers[randomIndex];
      reason = `Pocket protection active: All placed bets would exceed ${Math.round(targetPayoutRatio * 100)}% payout cap. Selected zero-bet pocket ${chosenNumber} (0 payout, 100% admin profit).`;
    } else {
      // All 37 numbers have bets: pick the one with absolute minimum payout liability
      candidates.sort((a, b) => a.payout - b.payout);
      chosenNumber = candidates[0].number;
      reason = `All 37 pockets betted. Selected pocket ${chosenNumber} for lowest possible payout liability (${candidates[0].payout} coins).`;
    }
  }

  const winningCoins = numberCoins[chosenNumber] || 0;
  const totalPayout = winningCoins * 36;
  const adminProfit = totalPool - totalPayout;

  return {
    winningNumber: chosenNumber,
    winningColor: getPocketColor(chosenNumber),
    totalPool,
    totalPayout,
    adminProfit,
    decisionReason: reason
  };
};

/**
 * Declare result and payout winners for a Roulette round
 */
const declareRouletteResult = async (round) => {
  if (round.isDeclared) return round;

  try {
    let winningNumber = round.winningNumber;
    let winningColor = round.winningColor;
    let totalPool = round.totalCoins || 0;
    let totalPayout = round.totalPayout || 0;
    let adminProfit = round.adminProfit || 0;
    let decisionReason = round.decisionReason;

    // If winning number was NOT pre-calculated at lock time, calculate now
    if (winningNumber === null || winningNumber === undefined) {
      const outcome = await determineRouletteWinner(round._id);
      winningNumber = outcome.winningNumber;
      winningColor = outcome.winningColor;
      totalPool = outcome.totalPool;
      totalPayout = outcome.totalPayout;
      adminProfit = outcome.adminProfit;
      decisionReason = outcome.decisionReason;
    } else {
      // Use the locked winningNumber so ball and declaration ALWAYS 100% match!
      if (!winningColor) winningColor = getPocketColor(winningNumber);
      const allBets = await RouletteBet.find({ roundId: round._id });
      totalPool = allBets.reduce((sum, b) => sum + (b.coins || 0), 0);
      const winningBetsTotal = allBets
        .filter((b) => Number(b.number) === Number(winningNumber))
        .reduce((sum, b) => sum + (b.coins || 0) * (b.multiplier || 36), 0);
      totalPayout = winningBetsTotal;
      adminProfit = totalPool - totalPayout;
    }

    // 1. Process winning bets
    const winningBets = await RouletteBet.find({
      roundId: round._id,
      number: winningNumber,
      status: ROULETTE_BET_STATUS.PENDING
    });

    for (const bet of winningBets) {
      const winAmount = bet.coins * (bet.multiplier || 36);
      bet.status = ROULETTE_BET_STATUS.WON;
      bet.winAmount = winAmount;
      bet.declaredAt = new Date();
      await bet.save();

      // Credit winner wallet
      const user = await User.findById(bet.userId);
      if (user) {
        const balanceBefore = user.walletBalance;
        user.walletBalance += winAmount;
        await user.save();

        const transaction = await Transaction.create({
          userId: user._id,
          amount: winAmount,
          type: TRANSACTION_TYPES.ROULETTE_WON,
          description: `Won Roulette round ${round.roundNumber} on number ${winningNumber}`,
          balanceBefore,
          balanceAfter: user.walletBalance,
          referenceId: bet._id,
          referenceModel: 'RouletteBet'
        });

        emitWalletUpdate(user._id, user.walletBalance, transaction);
      }
    }

    // 2. Mark remaining pending bets as LOST
    await RouletteBet.updateMany(
      {
        roundId: round._id,
        number: { $ne: winningNumber },
        status: ROULETTE_BET_STATUS.PENDING
      },
      {
        $set: {
          status: ROULETTE_BET_STATUS.LOST,
          winAmount: 0,
          declaredAt: new Date()
        }
      }
    );

    // 3. Mark Round as declared
    round.winningNumber = winningNumber;
    round.winningColor = winningColor;
    round.isDeclared = true;
    round.declaredAt = new Date();
    round.totalCoins = totalPool;
    round.totalPayout = totalPayout;
    round.adminProfit = adminProfit;
    round.decisionReason = decisionReason;
    round.status = ROULETTE_ROUND_STATUS.WIN_REVEAL;
    await round.save();

    console.log(
      `[Roulette] Declared ${round.roundNumber} -> Winner: ${winningNumber} (${winningColor.toUpperCase()}) | Pool: ${totalPool} | Payout: ${totalPayout} | Admin Profit: ${adminProfit}`
    );

    // 4. Emit winner socket event
    emitRouletteWinner({
      roundId: round._id,
      roundNumber: round.roundNumber,
      winningNumber,
      winningColor,
      totalPool,
      totalPayout,
      adminProfit
    });

    return round;
  } catch (err) {
    console.error(`[Roulette Error] Failed to declare ${round.roundNumber}:`, err.message);
    throw err;
  }
};

/**
 * Get or create current active Roulette round
 */
const getOrCreateCurrentRouletteRound = async () => {
  const now = new Date();
  const nowMs = now.getTime();
  const { startTime, bettingEndTime, spinStartTime, spinEndTime, winEndTime, endTime } =
    getAlignedRouletteWindow(now);
  const roundNumber = generateRouletteRoundNumber(startTime);

  // 1. Process past open rounds that reached bettingEndTime (10s: Enter Bet Lock & calculate winner)
  const expiredOpenRounds = await RouletteRound.find({
    status: ROULETTE_ROUND_STATUS.OPEN,
    bettingEndTime: { $lte: now }
  });

  for (const expRound of expiredOpenRounds) {
    if (expRound.winningNumber === null || expRound.winningNumber === undefined) {
      const outcome = await determineRouletteWinner(expRound._id);
      expRound.winningNumber = outcome.winningNumber;
      expRound.winningColor = outcome.winningColor;
      expRound.decisionReason = outcome.decisionReason;
    }
    expRound.status = ROULETTE_ROUND_STATUS.CALCULATING; // 3s Bet Lock phase (10s to 13s)
    await expRound.save();

    emitRouletteClosed(expRound);
  }

  // 2. Find or create current round
  let currentRound = await RouletteRound.findOne({
    $or: [{ startTime }, { roundNumber }]
  });

  const isPastBetting = nowMs >= bettingEndTime.getTime();
  const isPastSpinStart = nowMs >= spinStartTime.getTime();
  const isPastSpinEnd = nowMs >= spinEndTime.getTime();
  const isPastWinEnd = nowMs >= winEndTime.getTime();

  let phase = ROULETTE_ROUND_STATUS.OPEN;
  if (isPastWinEnd) {
    phase = ROULETTE_ROUND_STATUS.COOLDOWN;
  } else if (isPastSpinEnd) {
    phase = ROULETTE_ROUND_STATUS.WIN_REVEAL;
  } else if (isPastSpinStart) {
    phase = ROULETTE_ROUND_STATUS.SPINNING;
  } else if (isPastBetting) {
    phase = ROULETTE_ROUND_STATUS.CALCULATING; // BET LOCK!
  }

  if (!currentRound) {
    try {
      currentRound = await RouletteRound.create({
        roundNumber,
        startTime,
        bettingEndTime,
        spinStartTime,
        spinEndTime,
        winEndTime,
        endTime,
        status: phase
      });

      if (phase === ROULETTE_ROUND_STATUS.OPEN) {
        emitRouletteStarted(currentRound);
      }
    } catch (createErr) {
      currentRound = await RouletteRound.findOne({
        $or: [{ startTime }, { roundNumber }]
      });
    }
  }

  // Handle phase transitions for current round
  if (currentRound) {
    // A. At 10s: Betting is locked, pre-calculate winner immediately during Bet Lock!
    if (isPastBetting && (currentRound.winningNumber === null || currentRound.winningNumber === undefined)) {
      const outcome = await determineRouletteWinner(currentRound._id);
      currentRound.winningNumber = outcome.winningNumber;
      currentRound.winningColor = outcome.winningColor;
      currentRound.decisionReason = outcome.decisionReason;
      currentRound.status = isPastSpinStart
        ? ROULETTE_ROUND_STATUS.SPINNING
        : ROULETTE_ROUND_STATUS.CALCULATING;
      await currentRound.save();

      emitRouletteClosed(currentRound);
    }

    // B. At 13s: Spin starts towards the pre-calculated winner!
    if (isPastSpinStart && currentRound.status === ROULETTE_ROUND_STATUS.CALCULATING) {
      currentRound.status = ROULETTE_ROUND_STATUS.SPINNING;
      await currentRound.save();

      emitRouletteSpin({
        roundId: currentRound._id,
        roundNumber: currentRound.roundNumber,
        winningNumber: currentRound.winningNumber,
        winningColor: currentRound.winningColor,
        spinDurationMs: 9500,
        serverTime: new Date()
      });
    }

    // C. At 23s: Spin ended, declare result using the locked winning number!
    if (isPastSpinEnd && !currentRound.isDeclared) {
      await declareRouletteResult(currentRound);
    }
  }

  return currentRound;
};

// Periodic ticker for Roulette Engine (runs every 1 second)
let rouletteInterval = null;

const initRouletteEngine = () => {
  if (rouletteInterval) clearInterval(rouletteInterval);

  console.log(
    '[Roulette Engine] Dedicated 30s European Roulette initialized (10s Betting + 3s Calc + 10s Spin + 3s Win + 4s Cooldown, 60:40 Profit Ratio).'
  );

  // Initial check
  getOrCreateCurrentRouletteRound().catch((err) => {
    console.error('[Roulette Error] Initial check failed:', err.message);
  });

  rouletteInterval = setInterval(async () => {
    try {
      await getOrCreateCurrentRouletteRound();
    } catch (err) {
      console.error('[Roulette Error] Ticker error:', err.message);
    }
  }, 1000);
};

module.exports = {
  BETTING_DURATION_SEC,
  CALCULATE_DURATION_SEC,
  SPIN_DURATION_SEC,
  WIN_ANIMATION_SEC,
  COOLDOWN_SEC,
  ROUND_DURATION_SEC,
  generateRouletteRoundNumber,
  getAlignedRouletteWindow,
  getPocketColor,
  getOrCreateCurrentRouletteRound,
  determineRouletteWinner,
  declareRouletteResult,
  initRouletteEngine
};
