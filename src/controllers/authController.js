const jwt = require('jsonwebtoken');
const User = require('../models/User');
const config = require('../config/config');
const ApiError = require('../utils/ApiError');
const ApiResponse = require('../utils/ApiResponse');
const asyncHandler = require('../utils/asyncHandler');
const { ROLES, REFERRAL_SOURCES } = require('../constants');
const referralService = require('../services/referralService');
const { emitReferralJoined } = require('../services/socketService');

const generateToken = (userId) => {
  return jwt.sign({ id: userId }, config.jwtSecret, {
    expiresIn: config.jwtExpiresIn
  });
};

const publicUser = (user) => ({
  _id: user._id,
  id: user._id,
  name: user.name,
  phone: user.phone,
  email: user.email,
  role: user.role,
  walletBalance: user.walletBalance,
  payoutDetails: user.payoutDetails,
  referralCode: user.referralCode,
  referredBy: user.referredBy || null,
  referralAncestors: user.referralAncestors || [],
  commissionEligible: user.commissionEligible !== false,
  isActive: user.isActive
});

// @desc    Register a new user (Wallet starts at 0, no dummy bonus)
// @route   POST /api/v1/auth/register
const register = asyncHandler(async (req, res) => {
  const { name, phone, password, email, referralCode } = req.body;

  const userExists = await User.findOne({ phone });
  if (userExists) {
    throw new ApiError(409, 'User with this phone number already exists');
  }

  let referrer = null;
  let ancestors = [];
  if (referralCode && String(referralCode).trim()) {
    referrer = await referralService.resolveReferrer(referralCode);
    ancestors = referralService.buildAncestors(referrer);
  }

  const newReferralCode = await referralService.generateUniqueCode();

  const user = await User.create({
    name,
    phone,
    email: email || '',
    password,
    role: ROLES.USER,
    walletBalance: 0,
    referralCode: newReferralCode,
    referredBy: referrer?._id || null,
    referralAncestors: ancestors,
    referralBoundAt: referrer ? new Date() : null
  });

  if (referrer) {
    await referralService.createReferralRelation({
      user,
      referrer,
      code: referralCode,
      source: REFERRAL_SOURCES.REGISTRATION,
      ip: req.ip || '',
      deviceId: req.headers['x-device-id'] || ''
    });

    emitReferralJoined(referrer._id, {
      type: 'referral_joined',
      memberName: referralService.maskName(user.name),
      level: 1,
      message: `${referralService.maskName(user.name)} joined using your referral code.`
    });
  }

  const token = generateToken(user._id);

  res.status(201).json(
    new ApiResponse(
      201,
      {
        user: publicUser(user),
        token
      },
      'User registered successfully!'
    )
  );
});

// @desc    Login user
// @route   POST /api/v1/auth/login
const login = asyncHandler(async (req, res) => {
  const { phone, password } = req.body;

  if (!phone || !password) {
    throw new ApiError(400, 'Phone and password are required');
  }

  const user = await User.findOne({ phone }).select('+password');
  if (!user) {
    throw new ApiError(401, 'Invalid phone number or password');
  }

  const isMatch = await user.matchPassword(password);
  if (!isMatch) {
    throw new ApiError(401, 'Invalid phone number or password');
  }

  if (!user.isActive) {
    throw new ApiError(403, 'Account is deactivated. Please contact support.');
  }

  if (!user.referralCode) {
    await referralService.ensureReferralCode(user);
    user.referralCode = (await User.findById(user._id).select('referralCode'))?.referralCode;
  }

  const token = generateToken(user._id);

  res.status(200).json(
    new ApiResponse(
      200,
      {
        user: publicUser(user),
        token
      },
      'Logged in successfully'
    )
  );
});

// @desc    Get current user profile & wallet
// @route   GET /api/v1/auth/me
const getMe = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id);

  if (!user.referralCode) {
    await referralService.ensureReferralCode(user);
    user.referralCode = (await User.findById(user._id).select('referralCode'))?.referralCode;
  }

  res.status(200).json(
    new ApiResponse(
      200,
      {
        user: publicUser(user)
      },
      'Profile retrieved'
    )
  );
});

// @desc    Update user payout details (UPI / Bank Account)
// @route   PUT /api/v1/auth/payout-details
const updatePayoutDetails = asyncHandler(async (req, res) => {
  const { upiId, accountHolderName, accountNumber, ifscCode, bankName } = req.body;

  const user = await User.findById(req.user._id);
  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  if (!user.payoutDetails) {
    user.payoutDetails = {};
  }

  if (upiId !== undefined) user.payoutDetails.upiId = upiId.trim();
  if (accountHolderName !== undefined) user.payoutDetails.accountHolderName = accountHolderName.trim();
  if (accountNumber !== undefined) user.payoutDetails.accountNumber = accountNumber.trim();
  if (ifscCode !== undefined) user.payoutDetails.ifscCode = ifscCode.trim().toUpperCase();
  if (bankName !== undefined) user.payoutDetails.bankName = bankName.trim();

  await user.save();

  res.status(200).json(
    new ApiResponse(
      200,
      { payoutDetails: user.payoutDetails },
      'Payout details saved successfully'
    )
  );
});

module.exports = {
  register,
  login,
  getMe,
  updatePayoutDetails
};
