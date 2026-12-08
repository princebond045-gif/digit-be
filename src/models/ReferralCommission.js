const mongoose = require('mongoose');
const { REFERRAL_COMMISSION_STATUS, REFERRAL_LEVELS } = require('../constants');

const referralCommissionSchema = new mongoose.Schema(
  {
    beneficiaryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    sourceUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    sourceType: {
      type: String,
      enum: ['recharge', 'manual'],
      default: 'recharge'
    },
    sourceId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
      index: true
    },
    paymentOrderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PaymentOrder',
      default: null,
      index: true
    },
    level: {
      type: Number,
      enum: REFERRAL_LEVELS,
      required: true,
      index: true
    },
    rate: {
      type: Number,
      required: true,
      min: 0,
      max: 1
    },
    baseCoins: {
      type: Number,
      required: true,
      min: 0
    },
    commissionCoins: {
      type: Number,
      required: true,
      min: 0
    },
    status: {
      type: String,
      enum: Object.values(REFERRAL_COMMISSION_STATUS),
      default: REFERRAL_COMMISSION_STATUS.PROCESSING,
      index: true
    },
    reason: {
      type: String,
      default: ''
    },
    policyVersion: {
      type: Number,
      default: 1
    },
    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    approvedAt: {
      type: Date,
      default: null
    },
    creditedAt: {
      type: Date,
      default: null
    },
    ledgerTransactionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Transaction',
      default: null
    },
    idempotencyKey: {
      type: String,
      required: true,
      unique: true
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    }
  },
  { timestamps: true }
);

referralCommissionSchema.index({ beneficiaryId: 1, status: 1, createdAt: -1 });
referralCommissionSchema.index({ sourceUserId: 1, createdAt: -1 });
referralCommissionSchema.index(
  { paymentOrderId: 1, beneficiaryId: 1, level: 1 },
  { unique: true, partialFilterExpression: { paymentOrderId: { $type: 'objectId' } } }
);
referralCommissionSchema.index({ level: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model('ReferralCommission', referralCommissionSchema);
