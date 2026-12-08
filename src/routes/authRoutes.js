const express = require('express');
const { body } = require('express-validator');
const { register, login, getMe, updatePayoutDetails } = require('../controllers/authController');
const { protect } = require('../middleware/authMiddleware');
const { validate } = require('../middleware/validateMiddleware');

const router = express.Router();

router.post(
  '/register',
  [
    body('name').trim().notEmpty().withMessage('Name is required'),
    body('phone').trim().isLength({ min: 10, max: 15 }).withMessage('Valid phone number is required'),
    body('password').isLength({ min: 6 }).withMessage('Password must be at least 6 characters'),
    body('referralCode').optional({ values: 'falsy' }).isString().trim().isLength({ max: 16 }).withMessage('Invalid referral code'),
    validate
  ],
  register
);

router.post(
  '/login',
  [
    body('phone').trim().notEmpty().withMessage('Phone is required'),
    body('password').notEmpty().withMessage('Password is required'),
    validate
  ],
  login
);

router.get('/me', protect, getMe);
router.put('/payout-details', protect, updatePayoutDetails);

module.exports = router;
