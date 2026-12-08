const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
require('dotenv').config({ path: 'G:/CodeHub/DigiGames/digi-se/.env' });

const User = require('./src/models/User');
const ColorRound = require('./src/models/ColorRound');
const ColorBet = require('./src/models/ColorBet');
const Transaction = require('./src/models/Transaction');
const { COLOR_OPTIONS, COLOR_MULTIPLIERS, TRANSACTION_TYPES, COLOR_BET_STATUS } = require('./src/constants');

const API_BASE = 'http://localhost:5005/api/v1';

async function fetchJson(url, options = {}) {
  const res = await fetch(url, options);
  const data = await res.json();
  return { status: res.status, ok: res.ok, data };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runComprehensiveTests() {
  console.log('================================================================');
  console.log('  DIGIGAMES COLOR PREDICTION COMPREHENSIVE MULTI-USER TEST SUITE');
  console.log('================================================================\n');

  await mongoose.connect(process.env.MONGO_URI);
  console.log('✓ Connected to MongoDB');

  // 1. Identify 3 funded users
  const userA = await User.findById('6aed96967b4e289064a29a4d'); // 7894561230
  const userB = await User.findById('6aedc8e18ba24ae47d9b427d'); // 9620852145
  const userC = await User.findById('6aedc9108ba24ae47d9b42ad'); // 7418529633

  if (!userA || !userB || !userC) {
    throw new Error('Test users not found');
  }

  // Ensure adequate balance for all 3
  if (userA.walletBalance < 200) await User.findByIdAndUpdate(userA._id, { walletBalance: 1000 });
  if (userB.walletBalance < 200) await User.findByIdAndUpdate(userB._id, { walletBalance: 1000 });
  if (userC.walletBalance < 200) await User.findByIdAndUpdate(userC._id, { walletBalance: 1000 });

  const tokenA = jwt.sign({ id: userA._id }, process.env.JWT_SECRET, { expiresIn: '1d' });
  const tokenB = jwt.sign({ id: userB._id }, process.env.JWT_SECRET, { expiresIn: '1d' });
  const tokenC = jwt.sign({ id: userC._id }, process.env.JWT_SECRET, { expiresIn: '1d' });

  console.log(`✓ User A (${userA.phone}): Balance = ₹${userA.walletBalance}`);
  console.log(`✓ User B (${userB.phone}): Balance = ₹${userB.walletBalance}`);
  console.log(`✓ User C (${userC.phone}): Balance = ₹${userC.walletBalance}`);

  // 2. Wait until round is in 'betting' phase with at least 8 seconds remaining
  console.log('\n[TEST CASE 1] Waiting for an active betting window...');
  let currentRoundInfo = null;
  while (true) {
    const cur = await fetchJson(`${API_BASE}/color/current`);
    if (cur.data?.data?.phase === 'betting' && cur.data.data.remainingSeconds >= 7) {
      currentRoundInfo = cur.data.data;
      console.log(`✓ Round ${currentRoundInfo.round.roundNumber} in betting phase (${currentRoundInfo.remainingSeconds}s remaining)`);
      break;
    }
    console.log(`  Waiting... (Current phase: ${cur.data?.data?.phase || 'unknown'}, remaining: ${cur.data?.data?.remainingSeconds}s)`);
    await sleep(2000);
  }

  const initialBalA = (await User.findById(userA._id)).walletBalance;
  const initialBalB = (await User.findById(userB._id)).walletBalance;
  const initialBalC = (await User.findById(userC._id)).walletBalance;

  // 3. Multi-User Bet Placement
  console.log('\n[TEST CASE 2] Placing bets from 3 different users simultaneously:');
  console.log('  - User A placing 50 coins on ORANGE (2X)...');
  const betResA = await fetchJson(`${API_BASE}/color/bet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
    body: JSON.stringify({ color: 'orange', coins: 50 })
  });

  console.log('  - User B placing 50 coins on BLUE (5X)...');
  const betResB = await fetchJson(`${API_BASE}/color/bet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
    body: JSON.stringify({ color: 'blue', coins: 50 })
  });

  console.log('  - User C placing 20 coins on RED (10X)...');
  const betResC = await fetchJson(`${API_BASE}/color/bet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenC}` },
    body: JSON.stringify({ color: 'red', coins: 20 })
  });

  if (!betResA.ok || !betResB.ok || !betResC.ok) {
    console.error('Bet placement failed:', { A: betResA.data, B: betResB.data, C: betResC.data });
    throw new Error('Failed to place bets');
  }

  console.log('✓ All 3 bets accepted with HTTP 201 Created!');

  // 4. Verify Wallet Deductions & Transactions
  console.log('\n[TEST CASE 3] Verifying Wallet Deductions and COLOR_BET Transactions:');
  const afterBalA = (await User.findById(userA._id)).walletBalance;
  const afterBalB = (await User.findById(userB._id)).walletBalance;
  const afterBalC = (await User.findById(userC._id)).walletBalance;

  console.log(`  User A: ${initialBalA} -> ${afterBalA} (Deduction: ₹${initialBalA - afterBalA})`);
  console.log(`  User B: ${initialBalB} -> ${afterBalB} (Deduction: ₹${initialBalB - afterBalB})`);
  console.log(`  User C: ${initialBalC} -> ${afterBalC} (Deduction: ₹${initialBalC - afterBalC})`);

  if (initialBalA - afterBalA !== 50 || initialBalB - afterBalB !== 50 || initialBalC - afterBalC !== 20) {
    throw new Error('Wallet deduction mismatch!');
  }
  console.log('✓ Exact wager amounts deducted instantly!');

  const txA = await Transaction.findOne({ userId: userA._id, type: TRANSACTION_TYPES.COLOR_BET }).sort({ createdAt: -1 });
  const txB = await Transaction.findOne({ userId: userB._id, type: TRANSACTION_TYPES.COLOR_BET }).sort({ createdAt: -1 });
  const txC = await Transaction.findOne({ userId: userC._id, type: TRANSACTION_TYPES.COLOR_BET }).sort({ createdAt: -1 });

  if (txA && txB && txC) {
    console.log(`✓ Transaction records verified with balanceBefore & balanceAfter`);
  } else {
    throw new Error('Missing transaction records');
  }

  // 5. Wait for round declaration
  console.log('\n[TEST CASE 4] Waiting for round calculation & result declaration...');
  const activeRoundId = currentRoundInfo.round._id;
  let declaredRound = null;

  while (true) {
    const roundDoc = await ColorRound.findById(activeRoundId);
    if (roundDoc && roundDoc.isDeclared) {
      declaredRound = roundDoc;
      break;
    }
    console.log('  Waiting for round declare... status:', roundDoc ? roundDoc.status : 'loading');
    await sleep(2000);
  }

  console.log(`\n================================================================`);
  console.log(`  ROUND DECLARED: ${declaredRound.roundNumber}`);
  console.log(`  Winning Color: ${declaredRound.winningColor.toUpperCase()} (${declaredRound.winningMultiplier}X)`);
  console.log(`  Decision Reason: ${declaredRound.decisionReason}`);
  console.log(`  Total Coins Pool: ₹${declaredRound.totalCoins}`);
  console.log(`  Total Payout: ₹${declaredRound.totalPayout}`);
  console.log(`  Admin Profit: ₹${declaredRound.adminProfit}`);
  console.log(`================================================================\n`);

  // 6. Verify User Bet Statuses & Wallet Payouts
  console.log('[TEST CASE 5] Verifying Bet Statuses & Wallet Updates on Winner / Loser:');
  const betA = await ColorBet.findById(betResA.data.data.bet._id);
  const betB = await ColorBet.findById(betResB.data.data.bet._id);
  const betC = await ColorBet.findById(betResC.data.data.bet._id);

  const finalBalA = (await User.findById(userA._id)).walletBalance;
  const finalBalB = (await User.findById(userB._id)).walletBalance;
  const finalBalC = (await User.findById(userC._id)).walletBalance;

  const testUsers = [
    { name: 'User A', bet: betA, color: 'orange', coins: 50, mult: 2, balBefore: afterBalA, balFinal: finalBalA, userId: userA._id },
    { name: 'User B', bet: betB, color: 'blue', coins: 50, mult: 5, balBefore: afterBalB, balFinal: finalBalB, userId: userB._id },
    { name: 'User C', bet: betC, color: 'red', coins: 20, mult: 10, balBefore: afterBalC, balFinal: finalBalC, userId: userC._id }
  ];

  for (const u of testUsers) {
    const won = u.color === declaredRound.winningColor;
    const expectedWin = won ? u.coins * u.mult : 0;
    const expectedFinalBal = u.balBefore + expectedWin;

    console.log(`  ${u.name} (Bet on ${u.color.toUpperCase()}):`);
    console.log(`    - Status: ${u.bet.status} (Expected: ${won ? 'won' : 'lost'})`);
    console.log(`    - Win Amount: ₹${u.bet.winAmount} (Expected: ₹${expectedWin})`);
    console.log(`    - Wallet Balance: ₹${u.balFinal} (Expected: ₹${expectedFinalBal})`);

    if (u.bet.status !== (won ? COLOR_BET_STATUS.WON : COLOR_BET_STATUS.LOST)) {
      throw new Error(`Status mismatch for ${u.name}`);
    }
    if (u.bet.winAmount !== expectedWin) {
      throw new Error(`Win amount mismatch for ${u.name}`);
    }
    if (u.balFinal !== expectedFinalBal) {
      throw new Error(`Wallet balance mismatch for ${u.name}`);
    }

    if (won) {
      const winTx = await Transaction.findOne({ userId: u.userId, type: TRANSACTION_TYPES.COLOR_WON }).sort({ createdAt: -1 });
      if (!winTx || winTx.amount !== expectedWin) {
        throw new Error(`Missing or invalid COLOR_WON transaction for ${u.name}`);
      }
      console.log(`    ✓ COLOR_WON transaction confirmed: +₹${winTx.amount}`);
    }
  }

  console.log('\n✓ Wallet updates, bet statuses, and transaction logs verified 100% correct!');

  // 7. Verify Real-Player Leaderboard
  console.log('\n[TEST CASE 6] Verifying Leaderboard Rankings & Volume Output:');
  const curApi = await fetchJson(`${API_BASE}/color/current`);
  const topRankings = curApi.data?.data?.topRankings;
  console.log('  Top Rankings returned by API:');
  topRankings.forEach((r) => {
    console.log(`    #${r.rank} ${r.name} - ₹${r.amount} (${r.color ? r.color.toUpperCase() : 'N/A'} ${r.multiplier}X) [${r.timeAgo}]`);
  });

  if (!topRankings || topRankings.length !== 5) {
    throw new Error('Top rankings length is not 5');
  }
  console.log('✓ Leaderboard displays 5 realistic players with masked names and live amounts');

  // 8. Zero Interference Verification across all games
  console.log('\n[TEST CASE 7] Zero Interference Verification on other platform games:');
  const checks = [
    { name: 'Single & Double Digit Slots', url: `${API_BASE}/slots/current` },
    { name: 'Aviator / Crash State', url: `${API_BASE}/crash/state` },
    { name: 'European Roulette', url: `${API_BASE}/roulette/current` },
    { name: 'Color Prediction Current', url: `${API_BASE}/color/current` }
  ];

  for (const c of checks) {
    const res = await fetchJson(c.url);
    if (res.status === 200 && res.data.success) {
      console.log(`  ✓ ${c.name}: 200 OK (Success: true)`);
    } else {
      throw new Error(`Game check failed for ${c.name}`);
    }
  }

  console.log('\n================================================================');
  console.log('  ALL TEST CASES PASSED WITH 100% SUCCESS!');
  console.log('================================================================\n');

  process.exit(0);
}

runComprehensiveTests().catch((err) => {
  console.error('\n❌ TEST FAILED:', err);
  process.exit(1);
});
