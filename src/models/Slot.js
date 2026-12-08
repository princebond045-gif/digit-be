const mongoose = require('mongoose');
const { SLOT_STATUS } = require('../constants');

const slotSchema = new mongoose.Schema(
  {
    slotNumber: {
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
      index: true
    },
    endTime: {
      type: Date,
      required: true,
      index: true
    },
    status: {
      type: String,
      enum: Object.values(SLOT_STATUS),
      default: SLOT_STATUS.OPEN,
      index: true
    },
    // Single Digit Game (0-9)
    winningSingleDigit: {
      type: Number,
      default: null,
      min: 0,
      max: 9
    },
    isSingleDeclared: {
      type: Boolean,
      default: false
    },
    declaredSingleAt: {
      type: Date,
      default: null
    },
    totalSingleBets: {
      type: Number,
      default: 0
    },
    totalSingleCoins: {
      type: Number,
      default: 0
    },

    // Double Digit Game (10-99)
    winningDoubleDigit: {
      type: Number,
      default: null,
      min: 10,
      max: 99
    },
    isDoubleDeclared: {
      type: Boolean,
      default: false
    },
    declaredDoubleAt: {
      type: Date,
      default: null
    },
    totalDoubleBets: {
      type: Number,
      default: 0
    },
    totalDoubleCoins: {
      type: Number,
      default: 0
    },

    // Financial Metrics
    totalPayoutCoins: {
      type: Number,
      default: 0
    }
  },
  {
    timestamps: true
  }
);

module.exports = mongoose.model('Slot', slotSchema);
