const mongoose = require('mongoose');

const paymentOrderSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    razorpayOrderId: {
      type: String,
      required: true,
      unique: true,
      index: true
    },
    amountInRupees: {
      type: Number,
      required: true
    },
    coins: {
      type: Number,
      required: true
    },
    bonusCoins: {
      type: Number,
      default: 0
    },
    totalCoins: {
      type: Number,
      default: 0
    },
    commissionBaseCoins: {
      type: Number,
      default: 0
    },
    referralCodeUsed: {
      type: String,
      default: '',
      uppercase: true,
      trim: true
    },
    referredBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    status: {
      type: String,
      enum: ['created', 'processing', 'pending_approval', 'paid', 'failed', 'rejected', 'expired', 'refunded'],
      default: 'created',
      index: true
    },
    creditStatus: {
      type: String,
      enum: ['pending', 'credited', 'failed', 'refunded'],
      default: 'pending',
      index: true
    },
    commissionStatus: {
      type: String,
      enum: ['none', 'pending', 'processed', 'partial', 'failed', 'reversed'],
      default: 'none',
      index: true
    },
    razorpayPaymentId: {
      type: String,
      default: ''
    },
    razorpaySignature: {
      type: String,
      default: ''
    },
    gateway: {
      type: String,
      default: 'qfix'
    },
    qfixReference: {
      type: String,
      default: '',
      index: true
    },
    qfixPaymentId: {
      type: String,
      default: ''
    },
    qfixPaymentMode: {
      type: String,
      default: ''
    },
    screenshotUrl: {
      type: String,
      default: ''
    },
    utrNumber: {
      type: String,
      default: '',
      trim: true
    },
    adminNote: {
      type: String,
      default: ''
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    reviewedAt: {
      type: Date,
      default: null
    },
    paidAt: {
      type: Date,
      default: null
    },
    creditedAt: {
      type: Date,
      default: null
    },
    refundedAt: {
      type: Date,
      default: null
    },
    ipAddress: {
      type: String,
      default: ''
    },
    userAgent: {
      type: String,
      default: ''
    },
    idempotencyKey: {
      type: String,
      unique: true,
      sparse: true
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    }
  },
  {
    timestamps: true
  }
);

paymentOrderSchema.index({ userId: 1, createdAt: -1 });
paymentOrderSchema.index({ status: 1, createdAt: -1 });
paymentOrderSchema.index({ commissionStatus: 1, createdAt: -1 });

module.exports = mongoose.model('PaymentOrder', paymentOrderSchema);
