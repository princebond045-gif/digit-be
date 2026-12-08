const express = require('express');
const {
  getCurrentRouletteRound,
  placeRouletteBet,
  getRouletteHistory,
  getMyRouletteBets
} = require('../controllers/rouletteController');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();

// Public routes
router.get('/current', getCurrentRouletteRound);
router.get('/history', getRouletteHistory);

// Protected routes (User must be logged in)
router.post('/bet', protect, placeRouletteBet);
router.get('/my-bets', protect, getMyRouletteBets);

module.exports = router;
