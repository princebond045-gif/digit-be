const mongoose = require('mongoose');
const { ROULETTE_ROUND_STATUS } = require('../constants');

const rouletteRoundSchema = new mongoose.Schema(
  {
    roundNumber: {
      type: String,
      required: true,
      unique: true,
      index: true
    },
    startTime: {
      type: Date,
      required: true,
      unique: true,
      index: true
    },
    bettingEndTime: {
      type: Date,
      required: true,
      index: true
    },
    spinStartTime: {
      type: Date,
      required: true
    },
    spinEndTime: {
      type: Date,
      required: true
    },
    winEndTime: {
      type: Date,
      required: true
    },
    endTime: {
      type: Date,
      required: true,
      index: true
    },
    status: {
      type: String,
      enum: Object.values(ROULETTE_ROUND_STATUS),
      default: ROULETTE_ROUND_STATUS.OPEN,
      index: true
    },
    winningNumber: {
      type: Number,
      default: null,
      min: 0,
      max: 36
    },
    manualWinningNumber: {
      type: Number,
      default: null,
      min: 0,
      max: 36
    },
    winningColor: {
      type: String,
      enum: ['red', 'black', 'green', null],
      default: null
    },
    isDeclared: {
      type: Boolean,
      default: false
    },
    declaredAt: {
      type: Date,
      default: null
    },
    totalBets: {
      type: Number,
      default: 0
    },
    totalCoins: {
      type: Number,
      default: 0
    },
    totalPayout: {
      type: Number,
      default: 0
    },
    adminProfit: {
      type: Number,
      default: 0
    },
    decisionReason: {
      type: String,
      default: null
    }
  },
  {
    timestamps: true
  }
);

module.exports = mongoose.model('RouletteRound', rouletteRoundSchema);
