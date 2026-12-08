const mongoose = require('mongoose');
const { COLOR_BET_STATUS, COLOR_OPTIONS } = require('../constants');

const colorBetSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    roundId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ColorRound',
      required: true,
      index: true
    },
    color: {
      type: String,
      enum: COLOR_OPTIONS,
      required: true,
      lowercase: true,
      trim: true,
      index: true
    },
    coins: {
      type: Number,
      required: true,
      min: [1, 'Bet amount must be at least 1 coin']
    },
    multiplier: {
      type: Number,
      required: true
    },
    potentialWin: {
      type: Number,
      required: true
    },
    status: {
      type: String,
      enum: Object.values(COLOR_BET_STATUS),
      default: COLOR_BET_STATUS.PENDING,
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

colorBetSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model('ColorBet', colorBetSchema);
