/**
 * Backfill referral codes and relations for existing users.
 * Safe to run multiple times.
 *
 * Usage: npm run migrate:referrals
 */
const mongoose = require('mongoose');
const connectDB = require('../config/db');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const PaymentOrder = require('../models/PaymentOrder');
const ReferralRelation = require('../models/ReferralRelation');
const referralService = require('../services/referralService');
const { getPolicy } = require('../services/policyService');

const run = async () => {
  await connectDB();
  await getPolicy();

  const users = await User.find({
    $or: [{ referralCode: { $exists: false } }, { referralCode: null }, { referralCode: '' }]
  }).select('_id name phone referralCode referredBy referralAncestors referralBoundAt');

  let codesCreated = 0;
  let relationsCreated = 0;

  for (const user of users) {
    try {
      const code = await referralService.ensureReferralCode(user);
      if (code) codesCreated += 1;
      console.log(`[Referral migration] ${user.phone || user._id} -> ${code}`);
    } catch (err) {
      console.error(`[Referral migration] Failed for ${user.phone || user._id}: ${err.message}`);
    }
  }

  const referredUsers = await User.find({ referredBy: { $ne: null } }).select(
    '_id referredBy referralAncestors'
  );

  for (const user of referredUsers) {
    const exists = await ReferralRelation.exists({ userId: user._id });
    if (exists) continue;

    const referrer = await User.findById(user.referredBy).select('referralCode');
    if (!referrer) continue;

    await ReferralRelation.create({
      userId: user._id,
      referrerId: user.referredBy,
      ancestors: user.referralAncestors || [],
      codeUsed: referrer.referralCode || 'LEGACY',
      source: 'registration'
    });
    relationsCreated += 1;
  }

  // Existing transactions predate the status/source fields. Mark them posted so
  // wallet history and stats keep working after the upgrade.
  const transactionBackfill = await Transaction.updateMany(
    { status: { $exists: false } },
    { $set: { status: 'posted', source: 'adjustment' } }
  );

  // Backfill the new recharge accounting fields for existing payment orders.
  const orderBackfill = await PaymentOrder.updateMany(
    { totalCoins: { $exists: false } },
    [
      {
        $set: {
          totalCoins: { $add: ['$coins', { $ifNull: ['$bonusCoins', 0] }] },
          commissionBaseCoins: '$coins',
          creditStatus: {
            $cond: [{ $eq: ['$status', 'paid'] }, 'credited', 'pending']
          },
          commissionStatus: 'none'
        }
      }
    ]
  );

  console.log('===============================================');
  console.log(`[Referral migration] Users scanned: ${users.length}`);
  console.log(`[Referral migration] Codes created: ${codesCreated}`);
  console.log(`[Referral migration] Relations created: ${relationsCreated}`);
  console.log(`[Referral migration] Legacy transactions marked posted: ${transactionBackfill.modifiedCount}`);
  console.log(`[Referral migration] Payment orders backfilled: ${orderBackfill.modifiedCount}`);
  console.log('===============================================');

  await mongoose.disconnect();
  process.exit(0);
};

run().catch(async (err) => {
  console.error('[Referral migration] Fatal error:', err);
  await mongoose.disconnect();
  process.exit(1);
});
