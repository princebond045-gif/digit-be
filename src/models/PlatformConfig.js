const mongoose = require('mongoose');

const platformConfigSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: 'wallet_referral'
    },
    referral: {
      enabled: { type: Boolean, default: true },
      levels: {
        l1: { type: Number, default: 25, min: 0, max: 100 },
        l2: { type: Number, default: 10, min: 0, max: 100 },
        l3: { type: Number, default: 5, min: 0, max: 100 }
      },
      minRechargeCoins: { type: Number, default: 1, min: 0 },
      minCommissionCoins: { type: Number, default: 1, min: 0 },
      maxCommissionPerTxnCoins: { type: Number, default: 0, min: 0 },
      commissionOnAdminRecharge: { type: Boolean, default: false }
    },
    wallet: {
      minWithdrawalCoins: { type: Number, default: 100, min: 1 },
      maxWithdrawalCoins: { type: Number, default: 10000, min: 1 }
    },
    version: { type: Number, default: 1 },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    }
  },
  { timestamps: true }
);

module.exports = mongoose.model('PlatformConfig', platformConfigSchema);
