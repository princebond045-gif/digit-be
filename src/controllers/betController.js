const Bet = require('../models/Bet');
const Slot = require('../models/Slot');
const User = require('../models/User');
const Setting = require('../models/Setting');
const Transaction = require('../models/Transaction');
const RouletteBet = require('../models/RouletteBet');
const CrashBet = require('../models/CrashBet');
const ColorBet = require('../models/ColorBet');
const ApiResponse = require('../utils/ApiResponse');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { BET_TYPES, BET_STATUS, SLOT_STATUS, TRANSACTION_TYPES } = require('../constants');
const { emitNewBet, emitWalletUpdate } = require('../services/socketService');
const config = require('../config/config');

// @desc    Place bet(s) in active slot
// @route   POST /api/v1/bets/place
const placeBet = asyncHandler(async (req, res) => {
  const { slotId, gameType, bets } = req.body;

  if (!slotId || !gameType || !bets || !Array.isArray(bets) || bets.length === 0) {
    throw new ApiError(400, 'Invalid bet request. slotId, gameType, and array of bets required.');
  }

  if (![BET_TYPES.SINGLE, BET_TYPES.DOUBLE].includes(gameType)) {
    throw new ApiError(400, 'gameType must be "single" or "double"');
  }

  // Find slot
  const slot = await Slot.findById(slotId);
  if (!slot) {
    throw new ApiError(404, 'Slot not found');
  }

  const now = new Date();
  const startMs = new Date(slot.startTime).getTime();
  const bettingEndMs = slot.bettingEndTime
    ? new Date(slot.bettingEndTime).getTime()
    : startMs + (10 * 1000);

  if (slot.status !== SLOT_STATUS.OPEN || now.getTime() >= bettingEndMs) {
    throw new ApiError(400, 'Betting is closed for this round! Wheel is spinning.');
  }

  // Get active multiplier
  const setting = await Setting.findOne({ key: 'main_game_config' });
  const multiplier = gameType === BET_TYPES.SINGLE
    ? (setting?.singleMultiplier || config.defaultSingleMultiplier)
    : (setting?.doubleMultiplier || config.defaultDoubleMultiplier);

  // Validate all items in bets array & calculate total coins
  let totalCoinsNeeded = 0;
  const normalizedBets = [];

  for (const item of bets) {
    const num = parseInt(item.number, 10);
    const coins = parseInt(item.coins, 10);

    if (isNaN(num) || isNaN(coins) || coins <= 0) {
      throw new ApiError(400, 'Each bet must contain a valid number and positive coins');
    }

    if (gameType === BET_TYPES.SINGLE && (num < 0 || num > 9)) {
      throw new ApiError(400, `Single digit bet number must be between 0 and 9 (Received: ${num})`);
    }

    if (gameType === BET_TYPES.DOUBLE && (num < 10 || num > 99)) {
      throw new ApiError(400, `Double digit bet number must be between 10 and 99 (Received: ${num})`);
    }

    totalCoinsNeeded += coins;
    normalizedBets.push({
      userId: req.user._id,
      slotId: slot._id,
      gameType,
      number: num,
      coins,
      multiplier,
      potentialWin: coins * multiplier,
      status: BET_STATUS.PENDING
    });
  }

  // Check user balance
  const user = await User.findById(req.user._id);
  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  if (user.walletBalance < totalCoinsNeeded) {
    throw new ApiError(
      400,
      `Insufficient wallet balance. Needed: ${totalCoinsNeeded} coins, Available: ${user.walletBalance} coins`
    );
  }

  // Deduct balance and update user
  const balanceBefore = user.walletBalance;
  user.walletBalance -= totalCoinsNeeded;
  const balanceAfter = user.walletBalance;
  await user.save();

  // Create Bet records
  const createdBets = await Bet.insertMany(normalizedBets);

  // Create transaction record
  const numbersPlaced = normalizedBets.map((b) => `${b.number}(${b.coins}c)`).join(', ');
  const transaction = await Transaction.create({
    userId: user._id,
    type: TRANSACTION_TYPES.BET_PLACED,
    amount: -totalCoinsNeeded,
    balanceBefore,
    balanceAfter,
    referenceId: slot._id,
    description: `Placed ${gameType.toUpperCase()} Digit Bet on: [${numbersPlaced}] in ${slot.slotNumber}`
  });

  // Update Slot totals
  if (gameType === BET_TYPES.SINGLE) {
    slot.totalSingleBets += normalizedBets.length;
    slot.totalSingleCoins += totalCoinsNeeded;
  } else {
    slot.totalDoubleBets += normalizedBets.length;
    slot.totalDoubleCoins += totalCoinsNeeded;
  }
  await slot.save();

  // Notify socket rooms
  emitNewBet({
    slotId: slot._id,
    slotNumber: slot.slotNumber,
    gameType,
    bets: normalizedBets.map((b) => ({
      number: b.number,
      coins: b.coins,
      multiplier: b.multiplier
    })),
    user: {
      id: user._id,
      name: user.name,
      phone: user.phone
    },
    totalCoins: totalCoinsNeeded,
    createdAt: new Date()
  });

  emitWalletUpdate(user._id, user.walletBalance, transaction);

  res.status(201).json(
    new ApiResponse(
      201,
      {
        bets: createdBets,
        walletBalance: user.walletBalance,
        totalCoinsDeducted: totalCoinsNeeded
      },
      'Bets placed successfully!'
    )
  );
});

// @desc    Get user bet history across games (Single, Double, Roulette & Aviator)
// @route   GET /api/v1/bets/my-bets
const getMyBets = asyncHandler(async (req, res) => {
  const { slotId, gameType, status, page = 1, limit = 50 } = req.query;
  const userId = req.user._id;

  const pageNum = parseInt(page, 10) || 1;
  const limitNum = parseInt(limit, 10) || 50;
  const skip = (pageNum - 1) * limitNum;

  const selectedType = (gameType || 'ALL').toLowerCase();
  const selectedStatus = (status || 'ALL').toLowerCase();

  let formattedBets = [];
  let totalCount = 0;

  // 1. SPECIFIC FILTER: SINGLE or DOUBLE DIGIT
  if (selectedType === 'single' || selectedType === 'double') {
    const query = { userId, gameType: selectedType };
    if (slotId) query.slotId = slotId;
    if (selectedStatus !== 'all') query.status = selectedStatus;

    totalCount = await Bet.countDocuments(query);
    const dbBets = await Bet.find(query)
      .populate('slotId', 'slotNumber startTime endTime status winningSingleDigit winningDoubleDigit isSingleDeclared isDoubleDeclared')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum);

    formattedBets = dbBets.map((b) => ({
      _id: b._id,
      gameCategory: b.gameType,
      gameType: b.gameType,
      number: b.number,
      coins: b.coins,
      multiplier: b.multiplier,
      potentialWin: b.potentialWin,
      status: b.status,
      winAmount: b.winAmount,
      createdAt: b.createdAt,
      slotId: b.slotId
    }));
  }
  // 2. SPECIFIC FILTER: ROULETTE
  else if (selectedType === 'roulette') {
    const query = { userId };
    if (selectedStatus !== 'all') query.status = selectedStatus;

    totalCount = await RouletteBet.countDocuments(query);
    const dbBets = await RouletteBet.find(query)
      .populate('roundId', 'roundNumber startTime endTime status winningNumber winningColor isDeclared')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum);

    formattedBets = dbBets.map((b) => ({
      _id: b._id,
      gameCategory: 'roulette',
      gameType: 'roulette',
      number: b.number,
      coins: b.coins,
      multiplier: b.multiplier || 36,
      potentialWin: b.potentialWin,
      status: b.status,
      winAmount: b.winAmount,
      createdAt: b.createdAt,
      slotId: {
        _id: b.roundId?._id,
        slotNumber: b.roundId?.roundNumber || 'Roulette Round',
        startTime: b.roundId?.startTime || b.createdAt,
        endTime: b.roundId?.endTime,
        status: b.roundId?.status,
        winningNumber: b.roundId?.winningNumber,
        winningColor: b.roundId?.winningColor,
        isDeclared: b.roundId?.isDeclared,
        isSingleDeclared: false,
        isDoubleDeclared: false
      }
    }));
  }
  // 3. SPECIFIC FILTER: CRASH / AVIATOR
  else if (selectedType === 'crash' || selectedType === 'aviator') {
    const query = { userId };
    if (selectedStatus !== 'all') {
      if (selectedStatus === 'won') query.status = 'cashed_out';
      else if (selectedStatus === 'lost') query.status = 'lost';
      else if (selectedStatus === 'pending') query.status = 'active';
      else query.status = selectedStatus;
    }

    totalCount = await CrashBet.countDocuments(query);
    const dbBets = await CrashBet.find(query)
      .populate('roundId', 'roundNumber crashPoint status startTime crashedAt createdAt')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum);

    formattedBets = dbBets.map((b) => ({
      _id: b._id,
      gameCategory: 'crash',
      gameType: 'crash',
      number: b.cashedOut && b.cashoutMultiplier ? `${Number(b.cashoutMultiplier).toFixed(2)}x` : (b.roundId?.crashPoint ? `Crashed @${Number(b.roundId.crashPoint).toFixed(2)}x` : 'Flight In Progress'),
      coins: b.amount,
      multiplier: b.cashoutMultiplier || b.autoCashout || 0,
      potentialWin: b.winAmount || 0,
      status: b.status === 'cashed_out' ? 'won' : b.status === 'lost' ? 'lost' : 'pending',
      winAmount: b.winAmount || 0,
      createdAt: b.createdAt,
      slotId: {
        _id: b.roundId?._id,
        slotNumber: b.roundId?.roundNumber || 'Aviator Flight',
        startTime: b.roundId?.startTime || b.createdAt,
        endTime: b.roundId?.crashedAt || b.roundId?.createdAt,
        status: b.roundId?.status,
        crashPoint: b.roundId?.crashPoint,
        isDeclared: b.roundId?.status === 'crashed',
        isSingleDeclared: false,
        isDoubleDeclared: false
      }
    }));
  }
  // 4. SPECIFIC FILTER: COLOR PREDICTION
  else if (selectedType === 'color') {
    const query = { userId };
    if (selectedStatus !== 'all') query.status = selectedStatus;

    totalCount = await ColorBet.countDocuments(query);
    const dbBets = await ColorBet.find(query)
      .populate('roundId', 'roundNumber startTime endTime status winningNumber winningColor winningSize isDeclared')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum);

    formattedBets = dbBets.map((b) => ({
      _id: b._id,
      gameCategory: 'color',
      gameType: 'color',
      number: b.color ? b.color.toUpperCase() : 'COLOR',
      coins: b.coins,
      multiplier: b.multiplier,
      potentialWin: b.potentialWin,
      status: b.status,
      winAmount: b.winAmount,
      createdAt: b.createdAt,
      slotId: {
        _id: b.roundId?._id,
        slotNumber: b.roundId?.roundNumber || 'Color Round',
        startTime: b.roundId?.startTime || b.createdAt,
        endTime: b.roundId?.endTime,
        status: b.roundId?.status,
        winningNumber: b.roundId?.winningNumber,
        winningColor: b.roundId?.winningColor,
        winningSize: b.roundId?.winningSize,
        isDeclared: b.roundId?.isDeclared,
        isSingleDeclared: false,
        isDoubleDeclared: false
      }
    }));
  }
  // 5. ALL GAMES COMBINED
  else {
    // Query each game's bets
    const digitQuery = { userId };
    if (selectedStatus !== 'all') digitQuery.status = selectedStatus;

    const rouletteQuery = { userId };
    if (selectedStatus !== 'all') rouletteQuery.status = selectedStatus;

    const colorQuery = { userId };
    if (selectedStatus !== 'all') colorQuery.status = selectedStatus;

    const crashQuery = { userId };
    if (selectedStatus !== 'all') {
      if (selectedStatus === 'won') crashQuery.status = 'cashed_out';
      else if (selectedStatus === 'lost') crashQuery.status = 'lost';
      else if (selectedStatus === 'pending') crashQuery.status = 'active';
      else crashQuery.status = selectedStatus;
    }

    const [digitBets, rouletteBets, colorBets, crashBets, digitCount, rouletteCount, colorCount, crashCount] = await Promise.all([
      Bet.find(digitQuery)
        .populate('slotId', 'slotNumber startTime endTime status winningSingleDigit winningDoubleDigit isSingleDeclared isDoubleDeclared')
        .sort({ createdAt: -1 })
        .limit(limitNum),
      RouletteBet.find(rouletteQuery)
        .populate('roundId', 'roundNumber startTime endTime status winningNumber winningColor isDeclared')
        .sort({ createdAt: -1 })
        .limit(limitNum),
      ColorBet.find(colorQuery)
        .populate('roundId', 'roundNumber startTime endTime status winningNumber winningColor winningSize isDeclared')
        .sort({ createdAt: -1 })
        .limit(limitNum),
      CrashBet.find(crashQuery)
        .populate('roundId', 'roundNumber crashPoint status startTime crashedAt createdAt')
        .sort({ createdAt: -1 })
        .limit(limitNum),
      Bet.countDocuments(digitQuery),
      RouletteBet.countDocuments(rouletteQuery),
      ColorBet.countDocuments(colorQuery),
      CrashBet.countDocuments(crashQuery)
    ]);

    totalCount = digitCount + rouletteCount + colorCount + crashCount;

    const normDigit = digitBets.map((b) => ({
      _id: b._id,
      gameCategory: b.gameType,
      gameType: b.gameType,
      number: b.number,
      coins: b.coins,
      multiplier: b.multiplier,
      potentialWin: b.potentialWin,
      status: b.status,
      winAmount: b.winAmount,
      createdAt: b.createdAt,
      slotId: b.slotId
    }));

    const normRoulette = rouletteBets.map((b) => ({
      _id: b._id,
      gameCategory: 'roulette',
      gameType: 'roulette',
      number: b.number,
      coins: b.coins,
      multiplier: b.multiplier || 36,
      potentialWin: b.potentialWin,
      status: b.status,
      winAmount: b.winAmount,
      createdAt: b.createdAt,
      slotId: {
        _id: b.roundId?._id,
        slotNumber: b.roundId?.roundNumber || 'Roulette Round',
        startTime: b.roundId?.startTime || b.createdAt,
        endTime: b.roundId?.endTime,
        status: b.roundId?.status,
        winningNumber: b.roundId?.winningNumber,
        winningColor: b.roundId?.winningColor,
        isDeclared: b.roundId?.isDeclared,
        isSingleDeclared: false,
        isDoubleDeclared: false
      }
    }));

    const normCrash = crashBets.map((b) => ({
      _id: b._id,
      gameCategory: 'crash',
      gameType: 'crash',
      number: b.cashedOut && b.cashoutMultiplier ? `${Number(b.cashoutMultiplier).toFixed(2)}x` : (b.roundId?.crashPoint ? `Crashed @${Number(b.roundId.crashPoint).toFixed(2)}x` : 'Flight In Progress'),
      coins: b.amount,
      multiplier: b.cashoutMultiplier || b.autoCashout || 0,
      potentialWin: b.winAmount || 0,
      status: b.status === 'cashed_out' ? 'won' : b.status === 'lost' ? 'lost' : 'pending',
      winAmount: b.winAmount || 0,
      createdAt: b.createdAt,
      slotId: {
        _id: b.roundId?._id,
        slotNumber: b.roundId?.roundNumber || 'Aviator Flight',
        startTime: b.roundId?.startTime || b.createdAt,
        endTime: b.roundId?.crashedAt || b.roundId?.createdAt,
        status: b.roundId?.status,
        crashPoint: b.roundId?.crashPoint,
        isDeclared: b.roundId?.status === 'crashed',
        isSingleDeclared: false,
        isDoubleDeclared: false
      }
    }));

    const normColor = colorBets.map((b) => ({
      _id: b._id,
      gameCategory: 'color',
      gameType: 'color',
      number: b.color ? b.color.toUpperCase() : 'COLOR',
      coins: b.coins,
      multiplier: b.multiplier,
      potentialWin: b.potentialWin,
      status: b.status,
      winAmount: b.winAmount,
      createdAt: b.createdAt,
      slotId: {
        _id: b.roundId?._id,
        slotNumber: b.roundId?.roundNumber || 'Color Round',
        startTime: b.roundId?.startTime || b.createdAt,
        endTime: b.roundId?.endTime,
        status: b.roundId?.status,
        winningNumber: b.roundId?.winningNumber,
        winningColor: b.roundId?.winningColor,
        winningSize: b.roundId?.winningSize,
        isDeclared: b.roundId?.isDeclared,
        isSingleDeclared: false,
        isDoubleDeclared: false
      }
    }));

    formattedBets = [...normDigit, ...normRoulette, ...normColor, ...normCrash]
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, limitNum);
  }

  res.status(200).json(
    new ApiResponse(
      200,
      {
        bets: formattedBets,
        pagination: {
          total: totalCount,
          page: pageNum,
          pages: Math.ceil(totalCount / limitNum) || 1
        }
      },
      'User bets retrieved'
    )
  );
});

module.exports = {
  placeBet,
  getMyBets
};
