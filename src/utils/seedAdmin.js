const mongoose = require('mongoose');
const User = require('../models/User');
const Setting = require('../models/Setting');
const { ROLES } = require('../constants');
const config = require('../config/config');
const referralService = require('../services/referralService');
const { getPolicy } = require('../services/policyService');

const seedDefaultData = async () => {
  try {
    // 1. Seed or verify Admin User
    const adminPhone = '9999999999';
    let admin = await User.findOne({ phone: adminPhone });

    if (!admin) {
      admin = await User.create({
        name: 'Super Admin',
        phone: adminPhone,
        email: 'admin@digitgame.com',
        password: 'admin123456',
        role: ROLES.ADMIN,
        walletBalance: 1000000
      });
      console.log(`[Seed] Default Admin created successfully: Phone: ${adminPhone} / Pass: admin123456`);
    }

    if (!admin.referralCode) {
      await referralService.ensureReferralCode(admin);
    }

    // 2. Seed Referral & Wallet Policy
    await getPolicy();

    // 3. Seed Default Settings
    let setting = await Setting.findOne({ key: 'main_game_config' });
    if (!setting) {
      setting = await Setting.create({
        key: 'main_game_config',
        singleMultiplier: config.defaultSingleMultiplier,
        doubleMultiplier: config.defaultDoubleMultiplier,
        slotDurationMinutes: config.slotDurationMinutes,
        minBetCoins: 1,
        maxBetCoins: 50000
      });
      console.log('[Seed] Default settings created.');
    }
  } catch (error) {
    console.error('[Seed Error] Failed to seed default data:', error.message);
  }
};

// If run directly via CLI (node src/utils/seedAdmin.js)
if (require.main === module) {
  const connectDB = require('../config/db');
  connectDB().then(async () => {
    await seedDefaultData();
    console.log('[Seed] Completed.');
    process.exit(0);
  });
}

module.exports = seedDefaultData;
