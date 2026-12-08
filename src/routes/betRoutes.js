const express = require('express');
const { body } = require('express-validator');
const { placeBet, getMyBets } = require('../controllers/betController');
const { protect } = require('../middleware/authMiddleware');
const { validate } = require('../middleware/validateMiddleware');

const router = express.Router();

router.use(protect);

router.post(
  '/place',
  [
    body('slotId').isMongoId().withMessage('Valid slotId is required'),
    body('gameType').isIn(['single', 'double']).withMessage('gameType must be single or double'),
    body('bets').isArray({ min: 1 }).withMessage('At least one bet required'),
    validate
  ],
  placeBet
);

router.get('/my-bets', getMyBets);

module.exports = router;
