const express = require('express');
const { body } = require('express-validator');
const {
  getSlotBetSummary,
  declareWinner,
  getPendingSlots,
  getAllUsers,
  adjustUserWallet,
  getSettings,
  updateSettings,
  getManualPaymentSettings,
  updateManualPaymentSettings,
  getAdminOverview,
  getAllWithdrawals,
  approveWithdrawal,
  rejectWithdrawal,
  getAdminCrashLive,
  forceCrashNow,
  setForcedCrashMultiplier,
  overrideColorWinner
} = require('../controllers/adminController');
const { protect } = require('../middleware/authMiddleware');
const { requireAdmin } = require('../middleware/adminMiddleware');
const { validate } = require('../middleware/validateMiddleware');

const router = express.Router();

// All routes require authentication & admin role
router.use(protect, requireAdmin);

router.get('/overview', getAdminOverview);
router.get('/slot-summary', getSlotBetSummary);
router.get('/pending-slots', getPendingSlots);
router.get('/users', getAllUsers);
router.get('/settings', getSettings);
router.put('/settings', updateSettings);
router.get('/manual-payment-settings', getManualPaymentSettings);
router.put('/manual-payment-settings', updateManualPaymentSettings);

router.post(
  '/declare-winner',
  [
    body('slotId').isMongoId().withMessage('Valid slotId is required'),
    body('gameType').isIn(['single', 'double']).withMessage('gameType must be single or double'),
    body('winningNumber').isInt().withMessage('Winning number must be an integer'),
    validate
  ],
  declareWinner
);

router.post(
  '/adjust-wallet',
  [
    body('userId').isMongoId().withMessage('Valid userId is required'),
    body('amount').isNumeric().withMessage('Valid amount is required'),
    body('type').isIn(['credit', 'debit']).withMessage('Type must be credit or debit'),
    validate
  ],
  adjustUserWallet
);

// Payout / Withdrawal Management
router.get('/withdrawals', getAllWithdrawals);
router.post('/withdrawals/:id/approve', approveWithdrawal);
router.post('/withdrawals/:id/reject', rejectWithdrawal);

// Aviator / Crash Management
router.get('/crash/live', getAdminCrashLive);
router.post('/crash/force-crash', forceCrashNow);
router.post('/crash/set-multiplier', setForcedCrashMultiplier);

// Color Prediction Management
router.post('/color/override', overrideColorWinner);

module.exports = router;
