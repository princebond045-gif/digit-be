const mongoose = require('mongoose');
const { COLOR_ROUND_STATUS, COLOR_OPTIONS } = require('../constants');

const colorRoundSchema = new mongoose.Schema(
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
    calcEndTime: {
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
      enum: Object.values(COLOR_ROUND_STATUS),
      default: COLOR_ROUND_STATUS.OPEN,
      index: true
    },
    winningColor: {
      type: String,
      enum: [...COLOR_OPTIONS, null],
      default: null
    },
    winningMultiplier: {
      type: Number,
      default: null
    },
    manualWinningColor: {
      type: String,
      enum: [...COLOR_OPTIONS, null],
      default: null
    },
    colorPools: {
      red: { type: Number, default: 0 },
      green: { type: Number, default: 0 },
      blue: { type: Number, default: 0 },
      yellow: { type: Number, default: 0 },
      purple: { type: Number, default: 0 },
      orange: { type: Number, default: 0 }
    },
    colorBetsCount: {
      red: { type: Number, default: 0 },
      green: { type: Number, default: 0 },
      blue: { type: Number, default: 0 },
      yellow: { type: Number, default: 0 },
      purple: { type: Number, default: 0 },
      orange: { type: Number, default: 0 }
    },
    isDeclared: {
      type: Boolean,
      default: false
    },
    declaredAt: {
      type: Date,
      default: null
    },
    totalCoins: {
      type: Number,
      default: 0
    },
    totalBets: {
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
      default: ''
    },
    bigWinner: {
      name: { type: String, default: 'Player' },
      amount: { type: Number, default: 0 },
      avatar: { type: String, default: '' }
    }
  },
  {
    timestamps: true
  }
);

module.exports = mongoose.model('ColorRound', colorRoundSchema);
