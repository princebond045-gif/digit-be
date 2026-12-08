const mongoose = require('mongoose');

const settingSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: 'main_game_config'
    },
    singleMultiplier: {
      type: Number,
      default: 2 // 2x Double
    },
    doubleMultiplier: {
      type: Number,
      default: 2 // 2x Double
    },
    slotDurationMinutes: {
      type: Number,
      default: 10
    },
    minBetCoins: {
      type: Number,
      default: 1
    },
    maxBetCoins: {
      type: Number,
      default: 50000
    },
    // Automated 30:70 Profit Engine settings (70% min admin profit)
    autoDeclareOnSlotEnd: {
      type: Boolean,
      default: true // Automatically declare on slot end
    },
    targetUserPayoutRatio: {
      type: Number,
      default: 0.30 // 30%
    },
    targetAdminProfitRatio: {
      type: Number,
      default: 0.70 // 70%
    },
    declarationMode: {
      type: String,
      enum: ['auto_pilot', 'manual'],
      default: 'auto_pilot'
    },
    manualPayment: {
      upiId: { type: String, default: '', trim: true },
      upiName: { type: String, default: '', trim: true },
      qrCodeImage: { type: String, default: '' },
      instructions: {
        type: String,
        default: 'Scan QR or pay to the UPI ID, then upload your payment screenshot.'
      }
    }
  },
  {
    timestamps: true
  }
);

module.exports = mongoose.model('Setting', settingSchema);
