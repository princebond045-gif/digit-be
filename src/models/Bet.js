const mongoose = require('mongoose');
const { BET_TYPES, BET_STATUS } = require('../constants');

const betSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    slotId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Slot',
      required: true,
      index: true
    },
    gameType: {
      type: String,
      enum: Object.values(BET_TYPES),
      required: true,
      index: true
    },
    number: {
      type: Number,
      required: true,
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
      default: 2
    },
    potentialWin: {
      type: Number,
      required: true
    },
    status: {
      type: String,
      enum: Object.values(BET_STATUS),
      default: BET_STATUS.PENDING,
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

// Compound indexes for fast admin querying and user history lookups
betSchema.index({ slotId: 1, gameType: 1, number: 1 });
betSchema.index({ userId: 1, slotId: 1 });

module.exports = mongoose.model('Bet', betSchema);
