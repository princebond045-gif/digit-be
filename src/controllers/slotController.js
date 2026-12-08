const Slot = require('../models/Slot');
const RouletteRound = require('../models/RouletteRound');
const CrashRound = require('../models/CrashRound');
const ColorRound = require('../models/ColorRound');
const Setting = require('../models/Setting');
const ApiResponse = require('../utils/ApiResponse');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { getOrCreateCurrentSlot } = require('../services/slotScheduler');
const config = require('../config/config');

// Helper to get start and end of a date consistently in Indian Standard Time (IST - Asia/Kolkata)
const getDateRange = (dateStr) => {
  const now = new Date();
  let targetDate = now;

  if (dateStr === 'yesterday') {
    targetDate = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  } else if (dateStr && dateStr !== 'today') {
    targetDate = new Date(dateStr);
  }

  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  const parts = formatter.formatToParts(targetDate);
  const get = (type) => parts.find((p) => p.type === type)?.value;

  const year = get('year');
  const month = get('month');
  const day = get('day');

  const formattedDayCode = `${year}${month}${day}`;
  const dateString = `${year}-${month}-${day}`;

  // Start & end of IST day in UTC Date objects
  const startOfDay = new Date(`${dateString}T00:00:00.000+05:30`);
  const endOfDay = new Date(`${dateString}T23:59:59.999+05:30`);

  return { startOfDay, endOfDay, formattedDayCode, dateString };
};

// @desc    Get current active slot & remaining time (30s cycle: 15s betting + 4s bet lock + 3s win reveal + 8s next round)
// @route   GET /api/v1/slots/current
const getCurrentSlot = asyncHandler(async (req, res) => {
  const currentSlot = await getOrCreateCurrentSlot();
  const now = new Date();
  const nowMs = now.getTime();
  const startMs = new Date(currentSlot.startTime).getTime();
  const bettingEndMs = currentSlot.bettingEndTime
    ? new Date(currentSlot.bettingEndTime).getTime()
    : startMs + (15 * 1000);
  const calcEndMs = startMs + (19 * 1000);   // 15s betting + 4s bet lock
  const winEndMs = startMs + (22 * 1000);    // 19s + 3s win reveal
  const roundEndMs = new Date(currentSlot.endTime).getTime(); // 30s total cycle

  let setting = await Setting.findOne({ key: 'main_game_config' });
  if (!setting) {
    setting = {
      singleMultiplier: config.defaultSingleMultiplier,
      doubleMultiplier: config.defaultDoubleMultiplier
    };
  }

  const isBetting = currentSlot.status === 'open' && nowMs < bettingEndMs;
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

  res.status(200).json(
    new ApiResponse(
      200,
      {
        slot: currentSlot,
        serverTime: now,
        phase: isBetting
          ? 'betting'
          : isCalculating
          ? 'calculating'
          : isWinReveal
          ? 'win_reveal'
          : 'cooldown',
        remainingSeconds,
        calcRemainingSeconds,
        winRemainingSeconds,
        cooldownRemainingSeconds,
        bettingDurationSeconds: 15,
        calcDurationSeconds: 4,
        winDurationSeconds: 3,
        cooldownDurationSeconds: 8,
        totalRoundSeconds: 30,
        settings: {
          singleMultiplier: setting.singleMultiplier,
          doubleMultiplier: setting.doubleMultiplier
        }
      },
      'Current slot retrieved'
    )
  );
});

// @desc    Get past rounds with date filtering & daily summary across games (Digit, Roulette & Aviator)
// @route   GET /api/v1/slots/history
const getSlotHistory = asyncHandler(async (req, res) => {
  const page = parseInt(req.query.page || '1', 10);
  const limit = parseInt(req.query.limit || '20', 10);
  const skip = (page - 1) * limit;
  const { date, status, search, gameType = 'digit' } = req.query;

  const selectedGame = (gameType || 'digit').toLowerCase();
  let activeDateString = null;

  // 1. ROULETTE ROUND HISTORY
  if (selectedGame === 'roulette') {
    const query = {};
    if (date && date !== 'ALL') {
      const { startOfDay, endOfDay, formattedDayCode, dateString } = getDateRange(date);
      activeDateString = dateString;
      query.startTime = { $gte: startOfDay, $lte: endOfDay };
    }
    if (status && status !== 'ALL') {
      query.status = status;
    }
    if (search && search.trim()) {
      query.roundNumber = { $regex: search.trim(), $options: 'i' };
    }

    const [total, rounds, summaryData] = await Promise.all([
      RouletteRound.countDocuments(query),
      RouletteRound.find(query)
        .sort({ startTime: -1 })
        .skip(skip)
        .limit(limit),
      RouletteRound.aggregate([
        { $match: query },
        {
          $group: {
            _id: null,
            totalRounds: { $sum: 1 },
            totalPool: { $sum: '$totalCoins' },
            totalPayoutCoins: { $sum: '$totalPayout' },
            totalBets: { $sum: '$totalBets' }
          }
        }
      ])
    ]);

    const summary = summaryData[0] || {
      totalRounds: total,
      totalPool: 0,
      totalPayoutCoins: 0,
      totalBets: 0
    };

    const grossProfit = (summary.totalPool || 0) - (summary.totalPayoutCoins || 0);

    const normalizedSlots = rounds.map((r) => ({
      _id: r._id,
      gameCategory: 'roulette',
      slotNumber: r.roundNumber,
      startTime: r.startTime,
      endTime: r.endTime,
      status: r.status,
      winningNumber: r.winningNumber,
      winningColor: r.winningColor,
      isDeclared: r.isDeclared,
      totalBets: r.totalBets,
      totalSingleCoins: 0,
      totalDoubleCoins: 0,
      totalPool: r.totalCoins,
      totalPayoutCoins: r.totalPayout,
      grossProfit: r.adminProfit || (r.totalCoins - r.totalPayout)
    }));

    return res.status(200).json(
      new ApiResponse(
        200,
        {
          slots: normalizedSlots,
          gameType: 'roulette',
          pagination: {
            total,
            page,
            pages: Math.ceil(total / limit) || 1
          },
          summary: {
            totalRounds: summary.totalRounds || total,
            totalSingleCoins: 0,
            totalDoubleCoins: 0,
            totalPool: summary.totalPool || 0,
            totalPayoutCoins: summary.totalPayoutCoins || 0,
            grossProfit,
            activeDate: activeDateString
          }
        },
        'Roulette round history retrieved'
      )
    );
  }

  // 2. AVIATOR CRASH ROUND HISTORY
  if (selectedGame === 'crash' || selectedGame === 'aviator') {
    const query = {};
    if (date && date !== 'ALL') {
      const { startOfDay, endOfDay, formattedDayCode, dateString } = getDateRange(date);
      activeDateString = dateString;
      query.startTime = { $gte: startOfDay, $lte: endOfDay };
    }
    if (status && status !== 'ALL') {
      query.status = status;
    }
    if (search && search.trim()) {
      query.roundNumber = { $regex: search.trim(), $options: 'i' };
    }

    const [total, rounds, summaryData] = await Promise.all([
      CrashRound.countDocuments(query),
      CrashRound.find(query)
        .sort({ startTime: -1 })
        .skip(skip)
        .limit(limit),
      CrashRound.aggregate([
        { $match: query },
        {
          $group: {
            _id: null,
            totalRounds: { $sum: 1 },
            totalPool: { $sum: '$totalWagered' },
            totalPayoutCoins: { $sum: '$totalPayout' },
            totalBets: { $sum: '$totalBets' }
          }
        }
      ])
    ]);

    const summary = summaryData[0] || {
      totalRounds: total,
      totalPool: 0,
      totalPayoutCoins: 0,
      totalBets: 0
    };

    const grossProfit = (summary.totalPool || 0) - (summary.totalPayoutCoins || 0);

    const normalizedSlots = rounds.map((r) => ({
      _id: r._id,
      gameCategory: 'crash',
      slotNumber: r.roundNumber,
      startTime: r.startTime,
      endTime: r.crashedAt || r.updatedAt,
      status: r.status,
      crashPoint: r.crashMultiplier,
      isDeclared: r.status === 'crashed',
      totalBets: r.totalBets,
      totalSingleCoins: 0,
      totalDoubleCoins: 0,
      totalPool: r.totalWagered,
      totalPayoutCoins: r.totalPayout,
      grossProfit: r.totalWagered - r.totalPayout
    }));

    return res.status(200).json(
      new ApiResponse(
        200,
        {
          slots: normalizedSlots,
          gameType: 'crash',
          pagination: {
            total,
            page,
            pages: Math.ceil(total / limit) || 1
          },
          summary: {
            totalRounds: summary.totalRounds || total,
            totalSingleCoins: 0,
            totalDoubleCoins: 0,
            totalPool: summary.totalPool || 0,
            totalPayoutCoins: summary.totalPayoutCoins || 0,
            grossProfit,
            activeDate: activeDateString
          }
        },
        'Aviator crash round history retrieved'
      )
    );
  }

  // 3. COLOR PREDICTION ROUND HISTORY
  if (selectedGame === 'color') {
    const query = {};
    if (date && date !== 'ALL') {
      const { startOfDay, endOfDay, formattedDayCode, dateString } = getDateRange(date);
      activeDateString = dateString;
      query.startTime = { $gte: startOfDay, $lte: endOfDay };
    }
    if (status && status !== 'ALL') {
      query.status = status;
    }
    if (search && search.trim()) {
      query.roundNumber = { $regex: search.trim(), $options: 'i' };
    }

    const [total, rounds, summaryData] = await Promise.all([
      ColorRound.countDocuments(query),
      ColorRound.find(query)
        .sort({ startTime: -1 })
        .skip(skip)
        .limit(limit),
      ColorRound.aggregate([
        { $match: query },
        {
          $group: {
            _id: null,
            totalRounds: { $sum: 1 },
            totalPool: { $sum: '$totalCoins' },
            totalPayoutCoins: { $sum: '$totalPayout' },
            totalBets: { $sum: '$totalBets' }
          }
        }
      ])
    ]);

    const summary = summaryData[0] || {
      totalRounds: total,
      totalPool: 0,
      totalPayoutCoins: 0,
      totalBets: 0
    };

    const grossProfit = (summary.totalPool || 0) - (summary.totalPayoutCoins || 0);

    const normalizedSlots = rounds.map((r) => ({
      _id: r._id,
      gameCategory: 'color',
      slotNumber: r.roundNumber,
      startTime: r.startTime,
      endTime: r.endTime,
      status: r.status,
      winningNumber: r.winningNumber,
      winningColor: r.winningColor,
      winningSize: r.winningSize,
      isDeclared: r.isDeclared,
      totalBets: r.totalBets,
      totalSingleCoins: 0,
      totalDoubleCoins: 0,
      totalPool: r.totalCoins,
      totalPayoutCoins: r.totalPayout,
      grossProfit: r.adminProfit || ((r.totalCoins || 0) - (r.totalPayout || 0))
    }));

    return res.status(200).json(
      new ApiResponse(
        200,
        {
          slots: normalizedSlots,
          gameType: 'color',
          pagination: {
            total,
            page,
            pages: Math.ceil(total / limit) || 1
          },
          summary: {
            totalRounds: summary.totalRounds || total,
            totalSingleCoins: 0,
            totalDoubleCoins: 0,
            totalPool: summary.totalPool || 0,
            totalPayoutCoins: summary.totalPayoutCoins || 0,
            grossProfit,
            activeDate: activeDateString
          }
        },
        'Color prediction round history retrieved'
      )
    );
  }

  // 4. DIGIT ROUND HISTORY (Default)
  const query = {};

  // Date filtering
  if (date && date !== 'ALL') {
    const { formattedDayCode, dateString } = getDateRange(date);
    activeDateString = dateString;
    // Match slotNumber prefix e.g. SLOT-20261106-
    query.slotNumber = { $regex: `^SLOT-${formattedDayCode}` };
  }

  // Status filtering
  if (status && status !== 'ALL') {
    query.status = status;
  }

  // Search by exact or partial slot number
  if (search && search.trim()) {
    query.slotNumber = { $regex: search.trim(), $options: 'i' };
  }

  const [total, slots, summaryData] = await Promise.all([
    Slot.countDocuments(query),
    Slot.find(query)
      .sort({ startTime: -1 })
      .skip(skip)
      .limit(limit),
    Slot.aggregate([
      { $match: query },
      {
        $group: {
          _id: null,
          totalRounds: { $sum: 1 },
          totalSingleCoins: { $sum: '$totalSingleCoins' },
          totalDoubleCoins: { $sum: '$totalDoubleCoins' },
          totalPayoutCoins: { $sum: '$totalPayoutCoins' }
        }
      }
    ])
  ]);

  const summary = summaryData[0] || {
    totalRounds: total,
    totalSingleCoins: 0,
    totalDoubleCoins: 0,
    totalPayoutCoins: 0
  };

  const totalPool = (summary.totalSingleCoins || 0) + (summary.totalDoubleCoins || 0);
  const grossProfit = totalPool - (summary.totalPayoutCoins || 0);

  const normalizedSlots = slots.map((s) => ({
    _id: s._id,
    gameCategory: 'digit',
    slotNumber: s.slotNumber,
    startTime: s.startTime,
    endTime: s.endTime,
    status: s.status,
    winningSingleDigit: s.winningSingleDigit,
    winningDoubleDigit: s.winningDoubleDigit,
    isSingleDeclared: s.isSingleDeclared,
    isDoubleDeclared: s.isDoubleDeclared,
    totalSingleCoins: s.totalSingleCoins,
    totalDoubleCoins: s.totalDoubleCoins,
    totalPool: (s.totalSingleCoins || 0) + (s.totalDoubleCoins || 0),
    totalPayoutCoins: s.totalPayoutCoins || 0,
    grossProfit: ((s.totalSingleCoins || 0) + (s.totalDoubleCoins || 0)) - (s.totalPayoutCoins || 0)
  }));

  res.status(200).json(
    new ApiResponse(
      200,
      {
        slots: normalizedSlots,
        gameType: 'digit',
        pagination: {
          total,
          page,
          pages: Math.ceil(total / limit) || 1
        },
        summary: {
          totalRounds: summary.totalRounds || total,
          totalSingleCoins: summary.totalSingleCoins || 0,
          totalDoubleCoins: summary.totalDoubleCoins || 0,
          totalPool,
          totalPayoutCoins: summary.totalPayoutCoins || 0,
          grossProfit,
          activeDate: activeDateString
        }
      },
      'Slot history retrieved'
    )
  );
});

// @desc    Get single slot details
// @route   GET /api/v1/slots/:id
const getSlotById = asyncHandler(async (req, res) => {
  const slot = await Slot.findById(req.params.id);
  if (!slot) {
    throw new ApiError(404, 'Slot not found');
  }

  res.status(200).json(new ApiResponse(200, slot, 'Slot details retrieved'));
});

module.exports = {
  getCurrentSlot,
  getSlotHistory,
  getSlotById
};
