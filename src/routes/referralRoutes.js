const express = require('express');
const { body } = require('express-validator');
const {
  getMyReferral,
  validateCode,
  getPublicConfig,
  getTeam,
  getCommissions,
  applyCode
} = require('../controllers/referralController');
const { protect } = require('../middleware/authMiddleware');
const { validate } = require('../middleware/validateMiddleware');

const router = express.Router();

router.get('/validate-code', validateCode);
router.get('/public-config', getPublicConfig);

router.use(protect);

router.get('/me', getMyReferral);
router.get('/team', getTeam);
router.get('/commissions', getCommissions);
router.post(
  '/apply-code',
  [
    body('code').trim().notEmpty().withMessage('Referral code is required').isLength({ max: 16 }),
    validate
  ],
  applyCode
);

module.exports = router;
