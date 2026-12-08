const express = require('express');
const { body } = require('express-validator');
const { placeBet, cashout, getState, getHistory } = require('../controllers/crashController');
const { protect, optionalAuth } = require('../middleware/authMiddleware');
const { validate } = require('../middleware/validateMiddleware');

const router = express.Router();

// Public / Spectator endpoints
router.get('/history', getHistory);
router.get('/state', optionalAuth, getState);

// Authenticated game actions
router.post(
  '/bet',
  protect,
  [
    body('amount').isInt({ min: 1 }).withMessage('Bet amount must be at least 1 coin'),
    validate
  ],
  placeBet
);

router.post('/cashout', protect, cashout);

module.exports = router;
