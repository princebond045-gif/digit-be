const Bet = require('../models/Bet');
const Slot = require('../models/Slot');
const Setting = require('../models/Setting');
const { BET_TYPES, BET_STATUS } = require('../constants');
const config = require('../config/config');

/**
 * Intelligent 30:70 Automated Risk & Winning Engine
 * 
 * Rules:
 * - Multiplier: 2x (Double)
 * - User Payout Target: <= 30% of Total Slot Pool
 * - Admin Profit Target: >= 70% of Total Slot Pool
 * - Deficit Protection: If any number causes Payout > TotalPool or exceeds target ratio,
 *   it falls back to a 0-bet number so admin NEVER loses money from pocket.
 */

// Helper to get random item from an array
const getRandomItem = (arr) => {
  if (!arr || arr.length === 0) return null;
  const index = Math.floor(Math.random() * arr.length);
  return arr[index];
};

/**
 * Analyze slot bets and determine the optimal winning number
 * @param {Object} params
 * @param {string} params.slotId - ID of the slot
 * @param {string} params.gameType - 'single' (0-9) or 'double' (10-99)
 * @param {number} [params.multiplier=2] - Multiplier (default: 2)
 * @param {number} [params.targetPayoutRatio=0.30] - Max allowable payout ratio (30%)
 * @returns {Promise<Object>} Detailed decision audit and recommended number
 */
const determineWinningNumber = async ({
  slotId,
  gameType,
  multiplier = 2,
  targetPayoutRatio = 0.30
}) => {
  const minNum = gameType === BET_TYPES.SINGLE ? 0 : 10;
  const maxNum = gameType === BET_TYPES.SINGLE ? 9 : 99;
  const totalPossibleNumbers = maxNum - minNum + 1;

  // 1. Fetch all pending bets for this slot and gameType
  const bets = await Bet.find({
    slotId,
    gameType,
    status: BET_STATUS.PENDING
  });

  // Calculate Total Pool for this slot and gameType
  const totalPool = bets.reduce((sum, b) => sum + b.coins, 0);

  // Maximum coins we can payout while preserving admin's >= 40% profit
  const maxAllowedPayout = Math.floor(totalPool * targetPayoutRatio);

  // 2. Edge Case: Slot has ZERO bets placed (Empty Round)
  if (totalPool === 0 || bets.length === 0) {
    const randomNum = Math.floor(Math.random() * totalPossibleNumbers) + minNum;
    return {
      winningNumber: randomNum,
      totalPool: 0,
      coinsOnWinner: 0,
      payoutAmount: 0,
      adminProfitAmount: 0,
      payoutRatioPercent: 0,
      adminProfitRatioPercent: 100,
      isZeroBetFallback: true,
      decisionReason: 'Round was empty (0 bets placed). Selected purely random number.',
      allCandidates: []
    };
  }

  // 3. Build detailed metrics for EVERY candidate number in range
  const candidateMap = {};
  for (let i = minNum; i <= maxNum; i++) {
    candidateMap[i] = {
      number: i,
      users: new Set(),
      coins: 0,
      betsCount: 0
    };
  }

  for (const bet of bets) {
    if (candidateMap[bet.number]) {
      candidateMap[bet.number].users.add(bet.userId.toString());
      candidateMap[bet.number].coins += bet.coins;
      candidateMap[bet.number].betsCount += 1;
    }
  }

  // Calculate payout, admin profit, and payout ratio for each number
  const zeroBetCandidates = [];
  const profitableCandidates = [];
  const lossCandidates = [];
  const allCandidates = [];

  for (let i = minNum; i <= maxNum; i++) {
    const item = candidateMap[i];
    const userCount = item.users.size;
    const coins = item.coins;
    const payout = coins * multiplier;
    const adminProfit = totalPool - payout;
    const payoutRatio = totalPool > 0 ? payout / totalPool : 0;

    const data = {
      number: i,
      userCount,
      coins,
      betsCount: item.betsCount,
      payout,
      adminProfit,
      payoutRatio,
      payoutPercent: Math.round(payoutRatio * 100)
    };

    allCandidates.push(data);

    if (coins === 0) {
      zeroBetCandidates.push(data);
    } else if (payout <= maxAllowedPayout && payout <= totalPool) {
      profitableCandidates.push(data);
    } else {
      lossCandidates.push(data);
    }
  }

  // 4. Decision Selection Logic
  let selected = null;
  let decisionReason = '';
  let isZeroBetFallback = false;

  // Case A: Profitable candidates exist (Numbers where Payout <= 60% of Pool)
  if (profitableCandidates.length > 0) {
    // Sort profitable candidates by payout descending (closest to the 60% cap)
    profitableCandidates.sort((a, b) => b.payout - a.payout);

    // To prevent predictable patterns, consider top candidates near the 60% cap
    const topPayout = profitableCandidates[0].payout;
    // Numbers within 20% bracket of top payout
    const topTier = profitableCandidates.filter(
      (c) => c.payout >= topPayout * 0.75
    );

    // Pick pseudo-random from the top tier
    selected = getRandomItem(topTier) || profitableCandidates[0];
    decisionReason = `Selected profitable number [${selected.number}] with ${selected.payoutPercent}% payout (${selected.payout} coins) leaving ${selected.adminProfit} coins (${Math.round((selected.adminProfit / totalPool) * 100)}%) profit for admin.`;
  } else {
    // Case B: No profitable candidates!
    // This happens when:
    // - Only 1 user bet (e.g. 50 coins -> 100 payout > 50 pool)
    // - Or every single bet number has high bets exceeding the 60% limit
    // Fallback to a ZERO-BET NUMBER to protect admin pocket!
    if (zeroBetCandidates.length > 0) {
      selected = getRandomItem(zeroBetCandidates);
      isZeroBetFallback = true;
      decisionReason = `Pocket protection active: All bet numbers would exceed ${Math.round(targetPayoutRatio * 100)}% or cause loss. Picked zero-bet number [${selected.number}] (0 payout, 100% admin profit).`;
    } else {
      // Extremely rare edge case: Every single number (0-9) was covered with bets
      // Pick the number with the absolute minimum payout liability
      allCandidates.sort((a, b) => a.payout - b.payout);
      selected = allCandidates[0];
      decisionReason = `All numbers covered. Picked number [${selected.number}] with lowest payout liability (${selected.payout} coins).`;
    }
  }

  const finalPayoutRatio = totalPool > 0 ? (selected.payout / totalPool) * 100 : 0;
  const finalProfitRatio = totalPool > 0 ? (selected.adminProfit / totalPool) * 100 : 100;

  return {
    winningNumber: selected.number,
    totalPool,
    coinsOnWinner: selected.coins,
    payoutAmount: selected.payout,
    adminProfitAmount: selected.adminProfit,
    payoutRatioPercent: Math.round(finalPayoutRatio),
    adminProfitRatioPercent: Math.round(finalProfitRatio),
    isZeroBetFallback,
    decisionReason,
    allCandidates
  };
};

module.exports = {
  determineWinningNumber
};
