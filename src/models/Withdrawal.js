const mongoose = require('mongoose');
const { WITHDRAWAL_STATUS, PAYOUT_METHODS } = require('../constants');

const withdrawalSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    amount: {
      type: Number,
      required: true,
      min: [1, 'Amount must be at least 1']
    },
    payoutMethod: {
      type: String,
      enum: Object.values(PAYOUT_METHODS),
      required: true,
      default: PAYOUT_METHODS.UPI
    },
    payoutDetails: {
      upiId: { type: String, default: '' },
      accountHolderName: { type: String, default: '' },
      accountNumber: { type: String, default: '' },
      ifscCode: { type: String, default: '' },
      bankName: { type: String, default: '' }
    },
    status: {
      type: String,
      enum: Object.values(WITHDRAWAL_STATUS),
      default: WITHDRAWAL_STATUS.PENDING,
      index: true
    },
    adminNote: {
      type: String,
      default: ''
    },
    transactionReference: {
      type: String,
      default: '' // Bank UTR or UPI Reference ID
    },
    requestIp: {
      type: String,
      default: ''
    },
    userAgent: {
      type: String,
      default: ''
    },
    failureReason: {
      type: String,
      default: ''
    },
    approvedAt: {
      type: Date,
      default: null
    },
    rejectedAt: {
      type: Date,
      default: null
    },
    processedAt: {
      type: Date,
      default: null
    },
    processedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    }
  },
  {
    timestamps: true
  }
);

withdrawalSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model('Withdrawal', withdrawalSchema);
