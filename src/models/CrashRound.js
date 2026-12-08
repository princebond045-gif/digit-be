const mongoose = require('mongoose');
const { CRASH_ROUND_STATUS } = require('../constants');

const crashRoundSchema = new mongoose.Schema(
  {
    roundNumber: {
      type: String,
      required: true,
      unique: true,
      index: true
    },
    crashMultiplier: {
      type: Number,
      required: true
    },
    status: {
      type: String,
      enum: Object.values(CRASH_ROUND_STATUS),
      default: CRASH_ROUND_STATUS.BETTING,
      index: true
    },
    startTime: {
      type: Date,
      default: Date.now,
      index: true
    },
    flightStartTime: {
      type: Date,
      default: null
    },
    crashedAt: {
      type: Date,
      default: null
    },
    totalBets: {
      type: Number,
      default: 0
    },
    totalWagered: {
      type: Number,
      default: 0
    },
    totalPayout: {
      type: Number,
      default: 0
    }
  },
  {
    timestamps: true
  }
);

crashRoundSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('CrashRound', crashRoundSchema);
