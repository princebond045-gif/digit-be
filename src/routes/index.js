const express = require('express');
const authRoutes = require('./authRoutes');
const slotRoutes = require('./slotRoutes');
const betRoutes = require('./betRoutes');
const walletRoutes = require('./walletRoutes');
const adminRoutes = require('./adminRoutes');
const adminReferralRoutes = require('./adminReferralRoutes');
const referralRoutes = require('./referralRoutes');
const crashRoutes = require('./crashRoutes');
const rouletteRoutes = require('./rouletteRoutes');
const colorRoutes = require('./colorRoutes');

const router = express.Router();

router.use('/auth', authRoutes);
router.use('/slots', slotRoutes);
router.use('/bets', betRoutes);
router.use('/wallet', walletRoutes);
router.use('/referrals', referralRoutes);
router.use('/admin', adminRoutes);
router.use('/admin', adminReferralRoutes);
router.use('/crash', crashRoutes);
router.use('/roulette', rouletteRoutes);
router.use('/color', colorRoutes);

// Health check route
router.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok', timestamp: new Date().toISOString() });
});

module.exports = router;
