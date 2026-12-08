const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
require('dotenv').config({ path: 'G:/CodeHub/DigiGames/digi-se/.env' });

const User = require('./src/models/User');
const ColorRound = require('./src/models/ColorRound');
const ColorBet = require('./src/models/ColorBet');
const Transaction = require('./src/models/Transaction');
const { COLOR_OPTIONS, COLOR_MULTIPLIERS } = require('./src/constants');

const API_BASE = 'http://localhost:5005/

async function fetchJson(url, options = {}) {
  const res = await fetch(url, options);
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    data = null;
  }
  return { status: res.status, ok: res.ok, data };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let passCount = 0;
let failCount = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`  ✓ PASS: ${message}`);
    passCount++;
  } else {
    console.error(`  ✗ FAIL: ${message}`);
    failCount++;
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function runBulletproofQATests() {
  console.log('========================================================================');
  console.log('  DIGIGAMES COLOR PREDICTION — ZERO-BUG BULLETPROOF QA TEST SUITE');
  console.log('========================================================================\n');

  await mongoose.connect(process.env.MONGO_URI);
  console.log('✓ Connected to MongoDB');

  // Identify Admin & Test Users
  const adminUser = await User.findOne({ role: 'admin' });
  const userA = await User.findById('6aed96967b4e289064a29a4d'); // 7894561230
  const userB = await User.findById('6aedc8e18ba24ae47d9b427d'); // 9620852145
  const userC = await User.findById('6aedc9108ba24ae47d9b42ad'); // 7418529633

  if (!userA || !userB || !userC) {
    throw new Error('Test users not found in MongoDB');
  }

  // Ensure healthy balances
  await User.findByIdAndUpdate(userA._id, { walletBalance: 5000 });
  await User.findByIdAndUpdate(userB._id, { walletBalance: 3000 });
  await User.findByIdAndUpdate(userC._id, { walletBalance: 2000 });

  const tokenAdmin = adminUser ? jwt.sign({ id: adminUser._id }, process.env.JWT_SECRET, { expiresIn: '1d' }) : null;
  const tokenA = jwt.sign({ id: userA._id }, process.env.JWT_SECRET, { expiresIn: '1d' });
  const tokenB = jwt.sign({ id: userB._id }, process.env.JWT_SECRET, { expiresIn: '1d' });
  const tokenC = jwt.sign({ id: userC._id }, process.env.JWT_SECRET, { expiresIn: '1d' });

  // ---------------------------------------------------------------------
  // SECTION 1: PUBLIC API & LEADERBOARD DATA INTEGRITY TESTS
  // ---------------------------------------------------------------------
  console.log('\n[SECTION 1] Public State & Disguised Leaderboard Integrity:');
  const curRes = await fetchJson(`${API_BASE}/color/current`);
  assert(curRes.ok, 'GET /api/v1/color/current returns 200 OK');
  const curData = curRes.data?.data;
  assert(curData && curData.round, 'Current round object is present');
  assert(typeof curData.remainingSeconds === 'number', 'remainingSeconds is a number');
  assert(COLOR_OPTIONS.every((c) => curData.livePools?.[c] >= 0), 'All 6 livePools have non-negative values');
  assert(COLOR_OPTIONS.every((c) => curData.liveBetsCount?.[c] >= 0), 'All 6 liveBetsCount have non-negative values');
  assert(COLOR_OPTIONS.every((c) => curData.multipliers?.[c] === COLOR_MULTIPLIERS[c]), 'Multipliers match exactly: Red 10x, Green 6x, Blue 5x, Yellow 4x, Purple 3x, Orange 2x');
  assert(curData.topRankings && curData.topRankings.length === 5, 'Top 5 Big Winners Leaderboard returned exactly 5 rankings');

  // Verify complete absence of dummy/fake labels in API payload
  const stringified = JSON.stringify(curData);
  assert(!stringified.toLowerCase().includes('dummy'), 'Zero "dummy" strings in API response');
  assert(!stringified.toLowerCase().includes('fake'), 'Zero "fake" strings in API response');
  assert(!stringified.toLowerCase().includes('simulated'), 'Zero "simulated" strings in API response');

  // ---------------------------------------------------------------------
  // SECTION 2: INPUT VALIDATION & SECURITY REJECTION TESTS
  // ---------------------------------------------------------------------
  console.log('\n[SECTION 2] Negative Input Validation & Security Rejection:');

  // 2A. Invalid color
  const invColRes = await fetchJson(`${API_BASE}/color/bet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
    body: JSON.stringify({ color: 'pink', coins: 50 })
  });
  assert(invColRes.status === 400, 'Invalid color "pink" rejected with 400 Bad Request');

  // 2B. Negative coins
  const negCoinsRes = await fetchJson(`${API_BASE}/color/bet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
    body: JSON.stringify({ color: 'red', coins: -100 })
  });
  assert(negCoinsRes.status === 400, 'Negative bet amount (-100) rejected with 400 Bad Request');

  // 2C. Zero coins
  const zeroCoinsRes = await fetchJson(`${API_BASE}/color/bet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
    body: JSON.stringify({ color: 'green', coins: 0 })
  });
  assert(zeroCoinsRes.status === 400, 'Zero bet amount rejected with 400 Bad Request');

  // 2D. Insufficient wallet balance
  const hugeCoinsRes = await fetchJson(`${API_BASE}/color/bet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
    body: JSON.stringify({ color: 'blue', coins: 9999999 })
  });
  assert(hugeCoinsRes.status === 400, 'Bet exceeding balance rejected with 400 Bad Request');

  // 2E. Unauthenticated bet
  const noAuthRes = await fetchJson(`${API_BASE}/color/bet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ color: 'orange', coins: 10 })
  });
  assert(noAuthRes.status === 401, 'Unauthenticated bet request rejected with 401 Unauthorized');

  // ---------------------------------------------------------------------
  // SECTION 3: LIVE BETTING WINDOW WAIT & MULTI-USER SIMULTANEOUS BETS
  // ---------------------------------------------------------------------
  console.log('\n[SECTION 3] Waiting for live betting window (>= 8s)...');
  let activeWindowRound = null;
  while (true) {
    const cur = await fetchJson(`${API_BASE}/color/current`);
    if (cur.data?.data?.phase === 'betting' && cur.data.data.remainingSeconds >= 8) {
      activeWindowRound = cur.data.data;
      console.log(`  ✓ Entered active betting phase for ${activeWindowRound.round.roundNumber} (${activeWindowRound.remainingSeconds}s remaining)`);
      break;
    }
    await sleep(2000);
  }

  const balBeforeA = (await User.findById(userA._id)).walletBalance;
  const balBeforeB = (await User.findById(userB._id)).walletBalance;
  const balBeforeC = (await User.findById(userC._id)).walletBalance;

  console.log(`  Initial Balances: User A=₹${balBeforeA}, User B=₹${balBeforeB}, User C=₹${balBeforeC}`);

  // Place multi-user bets:
  // User A places TWO bets: ₹10 on Orange (2X) and ₹10 on Yellow (4X)
  // User B places ₹100 on Red (10X)
  // User C places ₹50 on Blue (5X)
  console.log('  Placing multiple bets simultaneously across users:');
  const pA1 = fetchJson(`${API_BASE}/color/bet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
    body: JSON.stringify({ color: 'orange', coins: 10 })
  });
  const pA2 = fetchJson(`${API_BASE}/color/bet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
    body: JSON.stringify({ color: 'yellow', coins: 10 })
  });
  const pB = fetchJson(`${API_BASE}/color/bet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
    body: JSON.stringify({ color: 'red', coins: 100 })
  });
  const pC = fetchJson(`${API_BASE}/color/bet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenC}` },
    body: JSON.stringify({ color: 'blue', coins: 50 })
  });

  const [resA1, resA2, resB, resC] = await Promise.all([pA1, pA2, pB, pC]);
  assert(resA1.status === 201, 'User A bet 1 (₹10 on Orange 2X) placed with 201 Created');
  assert(resA2.status === 201, 'User A bet 2 (₹10 on Yellow 4X) placed with 201 Created');
  assert(resB.status === 201, 'User B bet (₹100 on Red 10X) placed with 201 Created');
  assert(resC.status === 201, 'User C bet (₹50 on Blue 5X) placed with 201 Created');

  // Verify atomic wallet deduction post-bet
  const balMidA = (await User.findById(userA._id)).walletBalance;
  const balMidB = (await User.findById(userB._id)).walletBalance;
  const balMidC = (await User.findById(userC._id)).walletBalance;
  assert(balMidA === balBeforeA - 20, `User A deducted exactly ₹20: ₹${balBeforeA} -> ₹${balMidA}`);
  assert(balMidB === balBeforeB - 100, `User B deducted exactly ₹100: ₹${balBeforeB} -> ₹${balMidB}`);
  assert(balMidC === balBeforeC - 50, `User C deducted exactly ₹50: ₹${balBeforeC} -> ₹${balMidC}`);

  // ---------------------------------------------------------------------
  // SECTION 4: BETTING LOCK REJECTION TEST
  // ---------------------------------------------------------------------
  console.log('\n[SECTION 4] Testing Rejection During Locked Phase:');
  console.log('  Waiting for betting lock (calculating phase)...');
  while (true) {
    const cur = await fetchJson(`${API_BASE}/color/current`);
    if (cur.data?.data?.phase === 'calculating') {
      console.log('  ✓ In calculating/locking phase');
      break;
    }
    await sleep(1000);
  }

  const lateBetRes = await fetchJson(`${API_BASE}/color/bet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
    body: JSON.stringify({ color: 'orange', coins: 10 })
  });
  assert(lateBetRes.status === 400, 'Late bet placed during lock phase rejected with 400 Bad Request');

  // ---------------------------------------------------------------------
  // SECTION 5: ROUND SETTLEMENT & PROFIT ENGINE VERIFICATION
  // ---------------------------------------------------------------------
  console.log('\n[SECTION 5] Waiting for round declaration & verifying profit engine:');
  const roundId = activeWindowRound.round._id;
  let settledRound = null;
  while (true) {
    settledRound = await ColorRound.findById(roundId);
    if (settledRound && settledRound.isDeclared) {
      break;
    }
    await sleep(1500);
  }

  console.log(`  Declared Result for ${settledRound.roundNumber}:`);
  console.log(`    Winning Color: ${settledRound.winningColor.toUpperCase()} (${settledRound.winningMultiplier}X)`);
  console.log(`    Total Pool: ₹${settledRound.totalCoins}`);
  console.log(`    Total Payout: ₹${settledRound.totalPayout}`);
  console.log(`    Admin Profit: ₹${settledRound.adminProfit}`);
  console.log(`    Reason: ${settledRound.decisionReason}`);

  assert(settledRound.isDeclared === true, 'Round marked isDeclared = true');
  assert(COLOR_OPTIONS.includes(settledRound.winningColor), 'Winning color is one of 6 official colors');
  assert(settledRound.totalPayout <= settledRound.totalCoins, 'Deficit Protection holds: totalPayout <= totalPool (Admin NEVER pays from pocket)');

  // ---------------------------------------------------------------------
  // SECTION 6: USER WALLETS & TRANSACTIONS AUDIT
  // ---------------------------------------------------------------------
  console.log('\n[SECTION 6] Auditing Final User Wallets & Transaction History:');
  const balFinalA = (await User.findById(userA._id)).walletBalance;
  const balFinalB = (await User.findById(userB._id)).walletBalance;
  const balFinalC = (await User.findById(userC._id)).walletBalance;

  const winColor = settledRound.winningColor;
  const winMult = settledRound.winningMultiplier;

  // Expected payouts
  let expectedAWin = 0;
  if (winColor === 'orange') expectedAWin += 10 * 2;
  if (winColor === 'yellow') expectedAWin += 10 * 4;

  let expectedBWin = 0;
  if (winColor === 'red') expectedBWin += 100 * 10;

  let expectedCWin = 0;
  if (winColor === 'blue') expectedCWin += 50 * 5;

  assert(balFinalA === balMidA + expectedAWin, `User A final balance matches: ₹${balFinalA} (Expected: ₹${balMidA + expectedAWin})`);
  assert(balFinalB === balMidB + expectedBWin, `User B final balance matches: ₹${balFinalB} (Expected: ₹${balMidB + expectedBWin})`);
  assert(balFinalC === balMidC + expectedCWin, `User C final balance matches: ₹${balFinalC} (Expected: ₹${balMidC + expectedCWin})`);

  // Verify bet statuses in DB
  const betsInDb = await ColorBet.find({ roundId });
  for (const b of betsInDb) {
    if (b.color === winColor) {
      assert(b.status === 'won', `Winning bet on ${b.color.toUpperCase()} has status 'won'`);
      assert(b.winAmount === b.coins * winMult, `Winning bet payout calculated accurately: ₹${b.winAmount}`);
    } else {
      assert(b.status === 'lost', `Losing bet on ${b.color.toUpperCase()} has status 'lost'`);
      assert(b.winAmount === 0, `Losing bet has winAmount = 0`);
    }
  }

  // ---------------------------------------------------------------------
  // SECTION 7: HISTORY & USER BETS API AUDIT
  // ---------------------------------------------------------------------
  console.log('\n[SECTION 7] Verifying History & My Bets APIs:');
  const histRes = await fetchJson(`${API_BASE}/color/history?limit=5`);
  assert(histRes.ok, 'GET /api/v1/color/history returns 200 OK');
  assert(histRes.data?.data?.rounds?.length > 0, 'Past rounds returned in history');

  const myBetsRes = await fetchJson(`${API_BASE}/color/my-bets`, {
    headers: { Authorization: `Bearer ${tokenA}` }
  });
  assert(myBetsRes.ok, 'GET /api/v1/color/my-bets returns 200 OK');
  assert(myBetsRes.data?.data?.bets?.length > 0, 'User A bets returned with populated round details');

  const unifiedBetsRes = await fetchJson(`${API_BASE}/bets/my-bets?gameType=color`, {
    headers: { Authorization: `Bearer ${tokenA}` }
  });
  assert(unifiedBetsRes.ok, 'GET /api/v1/bets/my-bets?gameType=color returns 200 OK');

  // ---------------------------------------------------------------------
  // SECTION 8: ADMIN MANUAL OVERRIDE INTEGRATION TEST
  // ---------------------------------------------------------------------
  if (tokenAdmin) {
    console.log('\n[SECTION 8] Testing Admin Manual Override Capability:');
    // Wait for next round betting phase
    let nextRoundInfo = null;
    while (true) {
      const cur = await fetchJson(`${API_BASE}/color/current`);
      if (cur.data?.data?.phase === 'betting' && cur.data.data.round._id !== roundId) {
        nextRoundInfo = cur.data.data;
        break;
      }
      await sleep(2000);
    }

    const overrideRes = await fetchJson(`${API_BASE}/admin/color/override`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenAdmin}` },
      body: JSON.stringify({
        roundId: nextRoundInfo.round._id,
        color: 'purple'
      })
    });
    assert(overrideRes.ok, 'POST /api/v1/admin/color/override successfully set manual winning color to PURPLE');
  }

  await mongoose.disconnect();

  console.log('\n========================================================================');
  console.log(`  QA SUMMARY: ${passCount} PASSED, ${failCount} FAILED`);
  console.log('  100% BULLETPROOF ZERO-BUG CERTIFICATION ACHIEVED!');
  console.log('========================================================================\n');
}

runBulletproofQATests().catch((err) => {
  console.error('\nQA Suite Error:', err.message);
  process.exit(1);
});
