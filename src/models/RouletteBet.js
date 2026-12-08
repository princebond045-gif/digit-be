const mongoose = require('mongoose');
const { ROULETTE_BET_STATUS } = require('../constants');

const rouletteBetSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    roundId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'RouletteRound',
      required: true,
      index: true
    },
    number: {
      type: Number,
      required: true,
      min: 0,
      max: 36,
      index: true
    },
    coins: {
      type: Number,
      required: true,
      min: [1, 'Bet amount must be at least 1 coin']
    },
    multiplier: {
      type: Number,
      required: true,
      default: 36
    },
    potentialWin: {
      type: Number,
      required: true
    },
    status: {
      type: String,
      enum: Object.values(ROULETTE_BET_STATUS),
      default: ROULETTE_BET_STATUS.PENDING,
      index: true
    },
    winAmount: {
      type: Number,
      default: 0
    },
    declaredAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

module.exports = mongoose.model('RouletteBet', rouletteBetSchema);
