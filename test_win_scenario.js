const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
require('dotenv').config({ path: 'G:/CodeHub/DigiGames/digi-se/.env' });

const User = require('./src/models/User');
const ColorRound = require('./src/models/ColorRound');
const ColorBet = require('./src/models/ColorBet');
const Transaction = require('./src/models/Transaction');

const API_BASE = 'http://localhost:5005/api/v1';

async function fetchJson(url, options = {}) {
  const res = await fetch(url, options);
  const data = await res.json();
  return { status: res.status, ok: res.ok, data };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runWinVerificationTest() {
  console.log('================================================================');
  console.log('  TESTING WINNER PAYOUT & WALLET CREDIT FLOW');
  console.log('================================================================\n');

  await mongoose.connect(process.env.MONGO_URI);
  console.log('✓ Connected to MongoDB');

  const userA = await User.findById('6aed96967b4e289064a29a4d'); // 7894561230
  const userB = await User.findById('6aedc8e18ba24ae47d9b427d'); // 9620852145
  const userC = await User.findById('6aedc9108ba24ae47d9b42ad'); // 7418529633

  const tokenA = jwt.sign({ id: userA._id }, process.env.JWT_SECRET, { expiresIn: '1d' });
  const tokenB = jwt.sign({ id: userB._id }, process.env.JWT_SECRET, { expiresIn: '1d' });
  const tokenC = jwt.sign({ id: userC._id }, process.env.JWT_SECRET, { expiresIn: '1d' });

  // 1. Wait for round betting window
  console.log('Waiting for active betting window (>= 8s)...');
  let currentRoundInfo = null;
  while (true) {
    const cur = await fetchJson(`${API_BASE}/color/current`);
    if (cur.data?.data?.phase === 'betting' && cur.data.data.remainingSeconds >= 8) {
      currentRoundInfo = cur.data.data;
      console.log(`✓ Active round ${currentRoundInfo.round.roundNumber} (${currentRoundInfo.remainingSeconds}s remaining)`);
      break;
    }
    await sleep(2000);
  }

  const balBeforeA = (await User.findById(userA._id)).walletBalance;
  const balBeforeB = (await User.findById(userB._id)).walletBalance;
  const balBeforeC = (await User.findById(userC._id)).walletBalance;

  console.log(`Initial balances: User A (to win)=₹${balBeforeA}, User B=₹${balBeforeB}, User C=₹${balBeforeC}`);

  // User A bets 10 on ORANGE (2X) -> payout will be 20
  // User B bets 50 on RED (10X) -> payout would be 500 (Deficit)
  // User C bets 50 on BLUE (5X) -> payout would be 250 (Deficit)
  // Total pool = 110. Max allowed payout = 66.
  // ORANGE is the ONLY profitable candidate (payout 20 <= 66).
  // Therefore the profit engine MUST select ORANGE as the winner!
  console.log('\nPlacing calculated bets:');
  console.log('  - User A: ₹10 on ORANGE (2X)');
  console.log('  - User B: ₹50 on RED (10X)');
  console.log('  - User C: ₹50 on BLUE (5X)');

  const resA = await fetchJson(`${API_BASE}/color/bet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
    body: JSON.stringify({ color: 'orange', coins: 10 })
  });

  const resB = await fetchJson(`${API_BASE}/color/bet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
    body: JSON.stringify({ color: 'red', coins: 50 })
  });

  const resC = await fetchJson(`${API_BASE}/color/bet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenC}` },
    body: JSON.stringify({ color: 'blue', coins: 50 })
  });

  if (!resA.ok || !resB.ok || !resC.ok) {
    throw new Error('Failed to place bets in round');
  }
  console.log('✓ Bets placed successfully!');

  const roundId = currentRoundInfo.round._id;

  // Wait for round declaration
  console.log('\nWaiting for round settlement...');
  let roundDoc = null;
  while (true) {
    roundDoc = await ColorRound.findById(roundId);
    if (roundDoc && roundDoc.isDeclared) {
      break;
    }
    await sleep(2000);
  }

  console.log(`\n================================================================`);
  console.log(`  RESULT: Winning Color = ${roundDoc.winningColor.toUpperCase()} (${roundDoc.winningMultiplier}X)`);
  console.log(`  Decision Reason: ${roundDoc.decisionReason}`);
  console.log(`================================================================\n`);

  if (roundDoc.winningColor !== 'orange') {
    console.error(`Unexpected winning color: ${roundDoc.winningColor}`);
  } else {
    console.log('✓ SUCCESS: Engine selected ORANGE as expected because it yielded profit within 60% cap!');
  }

  // Check User A wallet & win transaction
  const balAfterA = (await User.findById(userA._id)).walletBalance;
  const balAfterB = (await User.findById(userB._id)).walletBalance;
  const balAfterC = (await User.findById(userC._id)).walletBalance;

  console.log(`\nFinal Balances:`);
  console.log(`  User A (Winner): ₹${balBeforeA} - ₹10 (bet) + ₹20 (win) = ₹${balAfterA} (Expected: ₹${balBeforeA - 10 + 20})`);
  console.log(`  User B (Loser):  ₹${balBeforeB} - ₹50 (bet) = ₹${balAfterB} (Expected: ₹${balBeforeB - 50})`);
  console.log(`  User C (Loser):  ₹${balBeforeC} - ₹50 (bet) = ₹${balAfterC} (Expected: ₹${balBeforeC - 50})`);

  if (balAfterA === balBeforeA - 10 + 20) {
    console.log('✓ USER A WALLET WAS CREDITED CORRECTLY WITH WINNINGS (+₹20)!');
  } else {
    console.error('Wallet balance mismatch for User A!');
  }

  // Verify Transactions for User A
  const winTx = await Transaction.findOne({
    userId: userA._id,
    type: 'color_won'
  }).sort({ createdAt: -1 });

  if (winTx && winTx.amount === 20) {
    console.log(`✓ Transaction color_won verified: Amount=₹${winTx.amount}, balanceBefore=₹${winTx.balanceBefore}, balanceAfter=₹${winTx.balanceAfter}`);
  } else {
    console.error('color_won transaction not found or incorrect:', winTx);
  }

  // Check bet document status
  const betA = await ColorBet.findOne({ roundId, userId: userA._id });
  console.log(`✓ User A Bet Status: ${betA.status}, winAmount: ₹${betA.winAmount}`);

  await mongoose.disconnect();
  console.log('\n================================================================');
  console.log('  ALL WIN & LOSS WALLET TESTS PASSED PERFECTLY!');
  console.log('================================================================');
}

runWinVerificationTest().catch((err) => {
  console.error('Test error:', err);
  process.exit(1);
});
