const mongoose = require('mongoose');
const { CRASH_BET_STATUS } = require('../constants');

const crashBetSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    userName: {
      type: String,
      default: 'Player'
    },
    roundId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'CrashRound',
      required: true,
      index: true
    },
    amount: {
      type: Number,
      required: true,
      min: [1, 'Bet amount must be at least 1 coin']
    },
    autoCashout: {
      type: Number,
      default: null,
      min: 1.01
    },
    cashedOut: {
      type: Boolean,
      default: false
    },
    cashoutMultiplier: {
      type: Number,
      default: null
    },
    winAmount: {
      type: Number,
      default: 0
    },
    status: {
      type: String,
      enum: Object.values(CRASH_BET_STATUS),
      default: CRASH_BET_STATUS.ACTIVE,
      index: true
    }
  },
  {
    timestamps: true
  }
);

crashBetSchema.index({ roundId: 1, userId: 1 });

module.exports = mongoose.model('CrashBet', crashBetSchema);
