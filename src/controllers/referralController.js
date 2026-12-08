const User = require('../models/User');
const ApiResponse = require('../utils/ApiResponse');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const config = require('../config/config');
const { REFERRAL_SOURCES } = require('../constants');
const referralService = require('../services/referralService');
const { getPolicy } = require('../services/policyService');
const { emitReferralJoined } = require('../services/socketService');
const { getClientBaseUrl } = require('../utils/urlHelper');

const buildReferralLink = (code, req) => {
  const base = (
    getClientBaseUrl(req) ||
    config.clientUrl ||
    'http://localhost:5173'
  ).replace(/\/+$/, '');
  return `${base}/register?ref=${encodeURIComponent(code)}`;
};

// @desc    Get current user's referral summary
// @route   GET /api/v1/referrals/me
const getMyReferral = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id);
  if (!user) throw new ApiError(404, 'User not found');

  if (!user.referralCode) {
    await referralService.ensureReferralCode(user);
    user.referralCode = (await User.findById(user._id).select('referralCode'))?.referralCode;
  }

  const [stats, policy, hasSuccessfulRecharge, referrer] = await Promise.all([
    referralService.getStats(user._id),
    getPolicy(),
    referralService.hasSuccessfulRecharge(user._id),
    user.referredBy
      ? User.findById(user.referredBy).select('name phone referralCode')
      : null
  ]);

  res.status(200).json(
    new ApiResponse(
      200,
      {
        code: user.referralCode,
        link: buildReferralLink(user.referralCode, req),
        rates: {
          l1: policy.referral.levels.l1,
          l2: policy.referral.levels.l2,
          l3: policy.referral.levels.l3
        },
        minRechargeCoins: policy.referral.minRechargeCoins,
        minCommissionCoins: policy.referral.minCommissionCoins,
        stats,
        referredBy: referrer
          ? {
              name: referralService.maskName(referrer.name),
              phone: referralService.maskPhone(referrer.phone),
              code: referrer.referralCode
            }
          : null,
        canApplyCode: !user.referredBy && !hasSuccessfulRecharge,
        commissionEligible: user.commissionEligible !== false,
        isActive: user.isActive
      },
      'Referral summary retrieved'
    )
  );
});

// @desc    Validate a referral code (public)
// @route   GET /api/v1/referrals/validate-code?code=DGXXXXXX
const validateCode = asyncHandler(async (req, res) => {
  const normalized = referralService.normalizeCode(req.query.code);
  if (!normalized) {
    return res.status(200).json(
      new ApiResponse(200, { valid: false, message: 'Referral code is required' }, 'Referral code checked')
    );
  }

  const referrer = await User.findOne({ referralCode: normalized }).select('name phone isActive referralCode');
  if (!referrer) {
    return res.status(200).json(
      new ApiResponse(200, { valid: false, message: 'Invalid referral code' }, 'Referral code checked')
    );
  }

  if (!referrer.isActive) {
    return res.status(200).json(
      new ApiResponse(
        200,
        { valid: false, message: 'This referral code belongs to an inactive account' },
        'Referral code checked'
      )
    );
  }

  res.status(200).json(
    new ApiResponse(
      200,
      {
        valid: true,
        code: referrer.referralCode,
        referrer: {
          name: referralService.maskName(referrer.name),
          phone: referralService.maskPhone(referrer.phone)
        }
      },
      'Referral code is valid'
    )
  );
});

// @desc    Public referral configuration
// @route   GET /api/v1/referrals/public-config
const getPublicConfig = asyncHandler(async (req, res) => {
  const publicConfig = await referralService.getPublicReferralConfig();
  res.status(200).json(new ApiResponse(200, publicConfig, 'Referral configuration retrieved'));
});

// @desc    Get user's downline for a level
// @route   GET /api/v1/referrals/team?level=1&page=1&limit=20
const getTeam = asyncHandler(async (req, res) => {
  const { level = 1, page = 1, limit = 20 } = req.query;
  const data = await referralService.getTeam(req.user._id, level, page, limit);
  res.status(200).json(new ApiResponse(200, data, 'Referral team retrieved'));
});

// @desc    Get user's commission history
// @route   GET /api/v1/referrals/commissions?status=&level=&page=1&limit=20
const getCommissions = asyncHandler(async (req, res) => {
  const { status = '', level = '', page = 1, limit = 20 } = req.query;
  const data = await referralService.getCommissionHistory(
    req.user._id,
    { status, level },
    page,
    limit
  );
  res.status(200).json(new ApiResponse(200, data, 'Referral commissions retrieved'));
});

// @desc    Apply a referral code before the first successful recharge
// @route   POST /api/v1/referrals/apply-code
const applyCode = asyncHandler(async (req, res) => {
  const { code } = req.body;
  const user = await User.findById(req.user._id);
  if (!user) throw new ApiError(404, 'User not found');

  const { referrer, ancestors } = await referralService.bindReferral(
    user,
    code,
    REFERRAL_SOURCES.PRE_DEPOSIT,
    {
      ip: req.ip || '',
      deviceId: req.headers['x-device-id'] || ''
    }
  );

  emitReferralJoined(referrer._id, {
    type: 'referral_joined',
    memberName: referralService.maskName(user.name),
    level: 1,
    message: `${referralService.maskName(user.name)} linked your referral code.`
  });

  res.status(200).json(
    new ApiResponse(
      200,
      {
        referredBy: {
          _id: referrer._id,
          name: referralService.maskName(referrer.name),
          code: referrer.referralCode
        },
        ancestors
      },
      'Referral code applied successfully'
    )
  );
});

module.exports = {
  getMyReferral,
  validateCode,
  getPublicConfig,
  getTeam,
  getCommissions,
  applyCode
};
