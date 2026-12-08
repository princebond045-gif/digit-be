const express = require('express');
const { body, param } = require('express-validator');
const {
  getReferralOverview,
  getReferralUsers,
  getReferralTree,
  getCommissions,
  approveCommission,
  reverseCommission,
  getRecharges,
  getRechargeDetail,
  approveManualRecharge,
  rejectManualRecharge,
  refundRecharge,
  getReferralSettings,
  updateReferralSettings,
  getAuditLogs,
  getUser360,
  updateUserStatus
} = require('../controllers/adminReferralController');
const { protect } = require('../middleware/authMiddleware');
const { requireAdmin } = require('../middleware/adminMiddleware');
const { validate } = require('../middleware/validateMiddleware');

const router = express.Router();

router.use(protect, requireAdmin);

// Referral dashboard / users / tree
router.get('/referrals/overview', getReferralOverview);
router.get('/referrals/users', getReferralUsers);
router.get(
  '/referrals/tree/:userId',
  [param('userId').isMongoId().withMessage('Valid user id is required'), validate],
  getReferralTree
);

// Commission ledger
router.get('/referrals/commissions', getCommissions);
router.post(
  '/referrals/commissions/:id/approve',
  [
    param('id').isMongoId().withMessage('Valid commission id is required'),
    body('reason').optional().isString().trim().isLength({ max: 500 }),
    validate
  ],
  approveCommission
);
router.post(
  '/referrals/commissions/:id/reverse',
  [
    param('id').isMongoId().withMessage('Valid commission id is required'),
    body('reason').trim().notEmpty().withMessage('Reason is required').isLength({ max: 500 }),
    validate
  ],
  reverseCommission
);

// Recharge orders
router.get('/recharges', getRecharges);
router.get(
  '/recharges/:id',
  [param('id').isMongoId().withMessage('Valid recharge id is required'), validate],
  getRechargeDetail
);
router.post(
  '/recharges/:id/approve',
  [
    param('id').isMongoId().withMessage('Valid recharge id is required'),
    body('adminNote').optional().isString().trim().isLength({ max: 500 }),
    validate
  ],
  approveManualRecharge
);
router.post(
  '/recharges/:id/reject',
  [
    param('id').isMongoId().withMessage('Valid recharge id is required'),
    body('reason').trim().notEmpty().withMessage('Reason is required').isLength({ max: 500 }),
    validate
  ],
  rejectManualRecharge
);
router.post(
  '/recharges/:id/refund',
  [
    param('id').isMongoId().withMessage('Valid recharge id is required'),
    body('reason').trim().notEmpty().withMessage('Reason is required').isLength({ max: 500 }),
    validate
  ],
  refundRecharge
);

// Settings
router.get('/referral-settings', getReferralSettings);
router.put(
  '/referral-settings',
  [
    body('reason').optional().isString().trim().isLength({ max: 500 }),
    validate
  ],
  updateReferralSettings
);

// Audit tracking
router.get('/audit-logs', getAuditLogs);

// User 360 + status controls
router.get(
  '/users/:id/360',
  [param('id').isMongoId().withMessage('Valid user id is required'), validate],
  getUser360
);
router.patch(
  '/users/:id/status',
  [
    param('id').isMongoId().withMessage('Valid user id is required'),
    body('isActive').optional().isBoolean(),
    body('commissionEligible').optional().isBoolean(),
    body('riskStatus').optional().isIn(['clear', 'watch', 'blocked']),
    body('reason').optional().isString().trim().isLength({ max: 500 }),
    validate
  ],
  updateUserStatus
);

module.exports = router;
