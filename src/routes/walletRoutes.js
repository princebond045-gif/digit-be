const express = require('express');
const { body } = require('express-validator');
const {
  getWallet,
  getTransactions,
  createPaymentOrder,
  verifyPayment,
  qfixCallback,
  getManualPaymentInfo,
  submitManualRecharge,
  getMyManualRecharges,
  requestWithdrawal,
  getMyWithdrawals
} = require('../controllers/walletController');
const { protect } = require('../middleware/authMiddleware');
const { validate } = require('../middleware/validateMiddleware');

const router = express.Router();

// QFix hosted checkout callback / return URL (public, no auth)
router.get('/qfix/callback', qfixCallback);
router.post('/qfix/callback', qfixCallback);

router.use(protect);

router.get('/', getWallet);
router.get('/transactions', getTransactions);

// QFix Top-up
router.post(
  '/create-order',
  [body('amountInRupees').isNumeric().withMessage('Valid amountInRupees is required'), validate],
  createPaymentOrder
);

router.post(
  '/verify-payment',
  [
    body('reference')
      .custom((value, { req }) => Boolean(value || req.body.qfixReference || req.body.orderId || req.body.razorpayOrderId))
      .withMessage('Payment reference is required'),
    validate
  ],
  verifyPayment
);

// Manual UPI / QR Top-up
router.get('/manual-payment-info', getManualPaymentInfo);
router.get('/manual-recharges', getMyManualRecharges);
router.post(
  '/manual-recharge',
  [
    body('amountInRupees').isFloat({ min: 10 }).withMessage('Minimum recharge amount is ₹10'),
    validate
  ],
  submitManualRecharge
);

// Payout / Withdrawal
router.post(
  '/withdraw',
  [
    body('amount').isFloat({ min: 1 }).withMessage('Valid withdrawal amount required'),
    body('payoutMethod').isIn(['upi', 'bank']).withMessage('payoutMethod must be upi or bank'),
    validate
  ],
  requestWithdrawal
);

router.get('/withdrawals', getMyWithdrawals);

module.exports = router;
