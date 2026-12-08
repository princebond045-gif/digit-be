const mongoose = require('mongoose');
const { REFERRAL_SOURCES } = require('../constants');

const referralRelationSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
      index: true
    },
    referrerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    ancestors: [
      {
        userId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User',
          required: true
        },
        level: {
          type: Number,
          enum: [1, 2, 3],
          required: true
        }
      }
    ],
    codeUsed: {
      type: String,
      required: true,
      uppercase: true,
      trim: true
    },
    source: {
      type: String,
      enum: Object.values(REFERRAL_SOURCES),
      default: REFERRAL_SOURCES.REGISTRATION
    },
    ip: {
      type: String,
      default: ''
    },
    deviceId: {
      type: String,
      default: ''
    }
  },
  { timestamps: true }
);

referralRelationSchema.index({ referrerId: 1, createdAt: -1 });

module.exports = mongoose.model('ReferralRelation', referralRelationSchema);
