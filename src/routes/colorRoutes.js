const express = require('express');
const {
  getCurrentColorRound,
  placeColorBet,
  getColorRoundHistory,
  getMyColorBets
} = require('../controllers/colorController');
const { protect, optionalAuth } = require('../middleware/authMiddleware');

const router = express.Router();

router.get('/current', optionalAuth, getCurrentColorRound);
router.get('/history', getColorRoundHistory);
router.post('/bet', protect, placeColorBet);
router.get('/my-bets', protect, getMyColorBets);

module.exports = router;
