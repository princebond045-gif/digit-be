const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { ROLES } = require('../constants');

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true
    },
    phone: {
      type: String,
      required: [true, 'Phone number is required'],
      unique: true,
      trim: true,
      index: true
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      default: ''
    },
    password: {
      type: String,
      required: [true, 'Password is required'],
      minlength: 6,
      select: false
    },
    role: {
      type: String,
      enum: Object.values(ROLES),
      default: ROLES.USER,
      index: true
    },
    walletBalance: {
      type: Number,
      default: 0,
      min: [0, 'Wallet balance cannot be negative']
    },
    referralCode: {
      type: String,
      unique: true,
      sparse: true,
      uppercase: true,
      trim: true,
      index: true
    },
    referredBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true
    },
    referralAncestors: [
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
    referralBoundAt: {
      type: Date,
      default: null
    },
    commissionEligible: {
      type: Boolean,
      default: true
    },
    riskStatus: {
      type: String,
      enum: ['clear', 'watch', 'blocked'],
      default: 'clear'
    },
    payoutDetails: {
      upiId: {
        type: String,
        default: '',
        trim: true
      },
      accountHolderName: {
        type: String,
        default: '',
        trim: true
      },
      accountNumber: {
        type: String,
        default: '',
        trim: true
      },
      ifscCode: {
        type: String,
        default: '',
        trim: true,
        uppercase: true
      },
      bankName: {
        type: String,
        default: '',
        trim: true
      }
    },
    isActive: {
      type: Boolean,
      default: true
    }
  },
  {
    timestamps: true
  }
);

userSchema.index({ 'referralAncestors.userId': 1, 'referralAncestors.level': 1 });
userSchema.index({ referredBy: 1, createdAt: -1 });

userSchema.pre('save', async function () {
  if (!this.isModified('password')) return;
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
});

userSchema.methods.matchPassword = async function (enteredPassword) {
  return await bcrypt.compare(enteredPassword, this.password);
};

module.exports = mongoose.model('User', userSchema);
