const Slot = require('../models/Slot');
const Setting = require('../models/Setting');
const config = require('../config/config');
const { SLOT_STATUS, BET_TYPES } = require('../constants');
const { emitSlotStarted, emitSlotClosed } = require('./socketService');
const { determineWinningNumber } = require('./winningEngine');
const { declareResultForSlot } = require('./payoutService');

// 30-Second Slot Engine for Single & Double Digit Game:
// 15s Betting (0-15s) + 4s Bet Lock/Calc (15-19s) + 3s Winner Number (19-22s) + 8s Next Round (22-30s) = 30s Total Cycle
const BETTING_DURATION_SEC = 15;
const CALCULATE_DURATION_SEC = 4;
const WIN_DURATION_SEC = 3;
const COOLDOWN_DURATION_SEC = 8;
const ROUND_DURATION_SEC =
  BETTING_DURATION_SEC +
  CALCULATE_DURATION_SEC +
  WIN_DURATION_SEC +
  COOLDOWN_DURATION_SEC; // 30s

const ROUND_DURATION_MS = ROUND_DURATION_SEC * 1000; // 30,000 ms
const BETTING_DURATION_MS = BETTING_DURATION_SEC * 1000; // 15,000 ms
const CALCULATE_DURATION_MS = CALCULATE_DURATION_SEC * 1000; // 4,000 ms
const WIN_DURATION_MS = WIN_DURATION_SEC * 1000; // 3,000 ms
const COOLDOWN_DURATION_MS = COOLDOWN_DURATION_SEC * 1000; // 8,000 ms

// Format slot number consistently with sequential epoch index: e.g. SLOT-20261113-00421
const generateSlotNumber = (startDate) => {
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
  return `SLOT-${dayCode}-${sequenceStr}`;
};

// Calculate aligned start, bettingEnd, calcEnd, winEnd, and endTime (epoch-aligned, timezone-agnostic)
const getAlignedSlotWindow = (date = new Date()) => {
  const nowMs = date.getTime();
  const startEpoch = Math.floor(nowMs / ROUND_DURATION_MS) * ROUND_DURATION_MS;
  const startTime = new Date(startEpoch);
  const bettingEndTime = new Date(startEpoch + BETTING_DURATION_MS);
  const calcEndTime = new Date(startEpoch + BETTING_DURATION_MS + CALCULATE_DURATION_MS);
  const winEndTime = new Date(
    startEpoch + BETTING_DURATION_MS + CALCULATE_DURATION_MS + WIN_DURATION_MS
  );
  const endTime = new Date(startEpoch + ROUND_DURATION_MS);

  return { startTime, bettingEndTime, calcEndTime, winEndTime, endTime };
};

// Auto-Pilot Declaration Handler for an expired slot
const handleAutoPilotDeclaration = async (slot) => {
  try {
    const setting = await Setting.findOne({ key: 'main_game_config' });
    const isAutoPilot = (setting?.declarationMode || 'auto_pilot') === 'auto_pilot';

    if (!isAutoPilot) {
      return; // Admin prefers manual declaration
    }

    const singleMultiplier = setting?.singleMultiplier || config.defaultSingleMultiplier || 2;
    const doubleMultiplier = setting?.doubleMultiplier || config.defaultDoubleMultiplier || 2;
    const targetPayoutRatio = setting?.targetUserPayoutRatio ?? 0.30;

    // Auto-declare Single Digit if not already declared
    if (!slot.isSingleDeclared) {
      const singleAnalysis = await determineWinningNumber({
        slotId: slot._id,
        gameType: BET_TYPES.SINGLE,
        multiplier: singleMultiplier,
        targetPayoutRatio
      });

      console.log(`[Auto-Pilot] Single Digit Slot ${slot.slotNumber} -> Winning Number: ${singleAnalysis.winningNumber} (${singleAnalysis.decisionReason})`);

      await declareResultForSlot({
        slotId: slot._id,
        gameType: BET_TYPES.SINGLE,
        winningNumber: singleAnalysis.winningNumber,
        declaredByAdminId: null
      });
    }

    // Auto-declare Double Digit if not already declared
    if (!slot.isDoubleDeclared) {
      const doubleAnalysis = await determineWinningNumber({
        slotId: slot._id,
        gameType: BET_TYPES.DOUBLE,
        multiplier: doubleMultiplier,
        targetPayoutRatio
      });

      console.log(`[Auto-Pilot] Double Digit Slot ${slot.slotNumber} -> Winning Number: ${doubleAnalysis.winningNumber} (${doubleAnalysis.decisionReason})`);

      await declareResultForSlot({
        slotId: slot._id,
        gameType: BET_TYPES.DOUBLE,
        winningNumber: doubleAnalysis.winningNumber,
        declaredByAdminId: null
      });
    }
  } catch (err) {
    console.error(`[Auto-Pilot Error] Slot ${slot.slotNumber} auto-declaration failed:`, err.message);
  }
};

// Get active open slot or auto-create if missing
const getOrCreateCurrentSlot = async () => {
  const now = new Date();
  const nowMs = now.getTime();
  const { startTime, bettingEndTime, calcEndTime, endTime } = getAlignedSlotWindow(now);
  const slotNumber = generateSlotNumber(startTime);

  // 1. Close past open slots that reached bettingEndTime (or endTime)
  const expiredOpenSlots = await Slot.find({
    status: SLOT_STATUS.OPEN,
    $or: [
      { bettingEndTime: { $lte: now } },
      { endTime: { $lte: now } },
      { startTime: { $lt: startTime } }
    ]
  });

  for (const expSlot of expiredOpenSlots) {
    const closed = await Slot.findOneAndUpdate(
      { _id: expSlot._id, status: SLOT_STATUS.OPEN },
      { $set: { status: SLOT_STATUS.CLOSED } },
      { new: true }
    );
    if (closed) {
      emitSlotClosed(closed);
    }
  }

  // 2. Find or create current slot by startTime OR slotNumber to guarantee single slot per round
  let currentSlot = await Slot.findOne({
    $or: [{ startTime }, { slotNumber }]
  });

  const isPastBetting = nowMs >= bettingEndTime.getTime();
  const isPastCalc = nowMs >= calcEndTime.getTime();

  if (!currentSlot) {
    try {
      currentSlot = await Slot.create({
        slotNumber,
        startTime,
        bettingEndTime,
        endTime,
        status: isPastBetting ? SLOT_STATUS.CLOSED : SLOT_STATUS.OPEN
      });
      if (!isPastBetting) {
        emitSlotStarted(currentSlot);
      } else {
        emitSlotClosed(currentSlot);
      }
    } catch (createErr) {
      currentSlot = await Slot.findOne({
        $or: [{ startTime }, { slotNumber }]
      });
    }
  } else if (currentSlot.status === SLOT_STATUS.OPEN && isPastBetting) {
    const closedCurrent = await Slot.findOneAndUpdate(
      { _id: currentSlot._id, status: SLOT_STATUS.OPEN },
      { $set: { status: SLOT_STATUS.CLOSED } },
      { new: true }
    );
    if (closedCurrent) {
      emitSlotClosed(closedCurrent);
      currentSlot = closedCurrent;
    }
  }

  // 3. Trigger 60:40 Auto-Pilot Winner Declaration after 4s bet lock (when isPastCalc = true)
  if (currentSlot && currentSlot.status === SLOT_STATUS.CLOSED && isPastCalc) {
    if (!currentSlot.isSingleDeclared || !currentSlot.isDoubleDeclared) {
      await handleAutoPilotDeclaration(currentSlot);
    }
  }

  return currentSlot;
};

// High-precision periodic ticker (runs every 1 second)
let schedulerInterval = null;

const startSlotScheduler = () => {
  if (schedulerInterval) clearInterval(schedulerInterval);

  console.log('[Scheduler] Slot 30-second digit cycle initialized (15s Betting + 4s Winner Reveal + 11s Cooldown with 60:40 Auto-Pilot).');
  // Run once immediately on start
  getOrCreateCurrentSlot().catch((err) => {
    console.error('[Scheduler Error] Initial slot check error:', err.message);
  });

  schedulerInterval = setInterval(async () => {
    try {
      await getOrCreateCurrentSlot();
    } catch (err) {
      console.error('[Scheduler Error] Error during tick:', err.message);
    }
  }, 1000);
};

module.exports = {
  generateSlotNumber,
  getAlignedSlotWindow,
  getOrCreateCurrentSlot,
  startSlotScheduler,
  handleAutoPilotDeclaration
};
