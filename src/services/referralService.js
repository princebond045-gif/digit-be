const crypto = require('crypto');
const User = require('../models/User');
const ReferralRelation = require('../models/ReferralRelation');
const ReferralCommission = require('../models/ReferralCommission');
const PaymentOrder = require('../models/PaymentOrder');
const ApiError = require('../utils/ApiError');
const { round2 } = require('../utils/money');
const { REFERRAL_SOURCES, REFERRAL_COMMISSION_STATUS } = require('../constants');

const CODE_PREFIX = 'DG';
const CODE_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;

const normalizeCode = (code) => String(code || '').trim().toUpperCase();

const generateCandidateCode = () => {
  let body = '';
  const bytes = crypto.randomBytes(CODE_LENGTH);
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    body += CODE_CHARSET[bytes[i] % CODE_CHARSET.length];
  }
  return `${CODE_PREFIX}${body}`;
};

const generateUniqueCode = async () => {
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const candidate = generateCandidateCode();
    const exists = await User.exists({ referralCode: candidate });
    if (!exists) return candidate;
  }
  throw new ApiError(500, 'Unable to generate a unique referral code. Please try again.');
};

const ensureReferralCode = async (user) => {
  if (!user) return null;
  if (user.referralCode) return user.referralCode;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = await generateUniqueCode();
    try {
      const updated = await User.findOneAndUpdate(
        {
          _id: user._id,
          $or: [{ referralCode: { $exists: false } }, { referralCode: null }, { referralCode: '' }]
        },
        { $set: { referralCode: code } },
        { new: true }
      );
      if (updated?.referralCode) return updated.referralCode;

      const fresh = await User.findById(user._id).select('referralCode');
      if (fresh?.referralCode) return fresh.referralCode;
    } catch (err) {
      if (err?.code !== 11000) throw err;
    }
  }

  throw new ApiError(500, 'Unable to assign a referral code. Please try again.');
};

const resolveReferrer = async (code) => {
  const normalized = normalizeCode(code);
  if (!normalized) throw new ApiError(400, 'Referral code is required');

  const referrer = await User.findOne({ referralCode: normalized });
  if (!referrer) throw new ApiError(404, 'Invalid referral code');
  if (!referrer.isActive) {
    throw new ApiError(400, 'This referral code belongs to an inactive account and cannot be used');
  }
  return referrer;
};

const buildAncestors = (referrer) => {
  if (!referrer) return [];
  const ancestors = [{ userId: referrer._id, level: 1 }];

  for (const ancestor of referrer.referralAncestors || []) {
    const nextLevel = Number(ancestor.level) + 1;
    if (nextLevel > 3) continue;
    const alreadyAdded = ancestors.some((item) => String(item.userId) === String(ancestor.userId));
    if (!alreadyAdded) {
      ancestors.push({ userId: ancestor.userId, level: nextLevel });
    }
  }

  return ancestors;
};

const assertNoCircularReferral = (user, referrer) => {
  if (String(user._id) === String(referrer._id)) {
    throw new ApiError(400, 'You cannot refer yourself');
  }

  const createsCycle = (referrer.referralAncestors || []).some(
    (ancestor) => String(ancestor.userId) === String(user._id)
  );
  if (createsCycle) {
    throw new ApiError(400, 'This referral would create a circular referral chain');
  }
};

const hasSuccessfulRecharge = async (userId) =>
  Boolean(
    await PaymentOrder.exists({
      userId,
      $or: [
        { status: 'paid' },
        { status: 'refunded' },
        { paidAt: { $ne: null } },
        { creditStatus: 'credited' }
      ]
    })
  );

const createReferralRelation = async ({ user, referrer, code, source, ip = '', deviceId = '' }) => {
  const ancestors = buildAncestors(referrer);

  await ReferralRelation.findOneAndUpdate(
    { userId: user._id },
    {
      $setOnInsert: {
        userId: user._id,
        referrerId: referrer._id,
        ancestors,
        codeUsed: normalizeCode(code),
        source,
        ip,
        deviceId
      }
    },
    { upsert: true, new: true }
  );

  return ancestors;
};

const bindReferral = async (user, code, source = REFERRAL_SOURCES.PRE_DEPOSIT, meta = {}) => {
  if (user.referredBy) {
    throw new ApiError(400, 'You already have a referrer linked to your account');
  }

  const referrer = await resolveReferrer(code);
  assertNoCircularReferral(user, referrer);

  if (source === REFERRAL_SOURCES.PRE_DEPOSIT) {
    if (await hasSuccessfulRecharge(user._id)) {
      throw new ApiError(400, 'Referral code can only be applied before your first successful recharge');
    }
  }

  const ancestors = buildAncestors(referrer);

  user.referredBy = referrer._id;
  user.referralAncestors = ancestors;
  user.referralBoundAt = new Date();
  await user.save();

  await createReferralRelation({
    user,
    referrer,
    code,
    source,
    ip: meta.ip || '',
    deviceId: meta.deviceId || ''
  });

  return { user, referrer, ancestors };
};

const maskPhone = (phone = '') => {
  const value = String(phone);
  if (value.length <= 4) return '******';
  return `${value.slice(0, 2)}******${value.slice(-2)}`;
};

const maskName = (name = '') => {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'Player';
  if (parts.length === 1) {
    return `${parts[0].slice(0, 2)}***`;
  }
  return `${parts[0]} ${parts[parts.length - 1][0]}.`;
};

const getLevelQuery = (userId, level) => {
  if (level === 1) return { referredBy: userId };
  return { referralAncestors: { $elemMatch: { userId, level } } };
};

const getTeam = async (userId, level = 1, page = 1, limit = 20) => {
  const levelNum = [1, 2, 3].includes(Number(level)) ? Number(level) : 1;
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.max(1, Math.min(100, parseInt(limit, 10) || 20));
  const skip = (pageNum - 1) * limitNum;
  const query = getLevelQuery(userId, levelNum);

  const [total, members] = await Promise.all([
    User.countDocuments(query),
    User.find(query)
      .select('name phone referralCode isActive createdAt')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .lean()
  ]);

  const memberIds = members.map((member) => member._id);

  let rechargeMap = new Map();
  let commissionMap = new Map();

  if (memberIds.length > 0) {
    const [rechargeRows, commissionRows] = await Promise.all([
      PaymentOrder.aggregate([
        { $match: { userId: { $in: memberIds }, status: 'paid' } },
        { $group: { _id: '$userId', totalCoins: { $sum: '$coins' }, count: { $sum: 1 } } }
      ]),
      ReferralCommission.aggregate([
        {
          $match: {
            beneficiaryId: userId,
            sourceUserId: { $in: memberIds },
            level: levelNum,
            status: REFERRAL_COMMISSION_STATUS.CREDITED
          }
        },
        { $group: { _id: '$sourceUserId', totalCoins: { $sum: '$commissionCoins' }, count: { $sum: 1 } } }
      ])
    ]);

    rechargeMap = new Map(rechargeRows.map((row) => [String(row._id), row]));
    commissionMap = new Map(commissionRows.map((row) => [String(row._id), row]));
  }

  return {
    members: members.map((member) => {
      const recharge = rechargeMap.get(String(member._id));
      const commission = commissionMap.get(String(member._id));
      return {
        _id: member._id,
        name: maskName(member.name),
        phone: maskPhone(member.phone),
        referralCode: member.referralCode,
        isActive: member.isActive,
        joinedAt: member.createdAt,
        totalRechargeCoins: round2(recharge?.totalCoins || 0),
        rechargeCount: recharge?.count || 0,
        commissionCoins: round2(commission?.totalCoins || 0),
        commissionCount: commission?.count || 0
      };
    }),
    pagination: {
      total,
      page: pageNum,
      pages: Math.ceil(total / limitNum) || 1
    }
  };
};

const getStats = async (userId) => {
  const [l1, l2, l3, teamUsers, commissionRows] = await Promise.all([
    User.countDocuments({ referredBy: userId }),
    User.countDocuments({ referralAncestors: { $elemMatch: { userId, level: 2 } } }),
    User.countDocuments({ referralAncestors: { $elemMatch: { userId, level: 3 } } }),
    User.find({
      $or: [{ referredBy: userId }, { 'referralAncestors.userId': userId }]
    })
      .select('_id')
      .lean(),
    ReferralCommission.aggregate([
      { $match: { beneficiaryId: userId } },
      { $group: { _id: '$status', totalCoins: { $sum: '$commissionCoins' }, count: { $sum: 1 } } }
    ])
  ]);

  const teamIds = teamUsers.map((member) => member._id);
  let totalRechargeCoins = 0;
  let totalRechargeCount = 0;

  if (teamIds.length > 0) {
    const rechargeAgg = await PaymentOrder.aggregate([
      { $match: { userId: { $in: teamIds }, status: 'paid' } },
      { $group: { _id: null, totalCoins: { $sum: '$coins' }, count: { $sum: 1 } } }
    ]);
    totalRechargeCoins = round2(rechargeAgg[0]?.totalCoins || 0);
    totalRechargeCount = rechargeAgg[0]?.count || 0;
  }

  const commission = {
    credited: 0,
    ineligible: 0,
    reversed: 0,
    failed: 0,
    total: 0
  };
  let commissionCount = 0;

  for (const row of commissionRows) {
    const amount = round2(row.totalCoins || 0);
    commissionCount += row.count || 0;
    if (row._id === REFERRAL_COMMISSION_STATUS.CREDITED) commission.credited = amount;
    if (row._id === REFERRAL_COMMISSION_STATUS.INELIGIBLE) commission.ineligible = amount;
    if (row._id === REFERRAL_COMMISSION_STATUS.REVERSED) commission.reversed = amount;
    if (row._id === REFERRAL_COMMISSION_STATUS.FAILED) commission.failed = amount;
  }

  commission.total = round2(commission.credited + commission.ineligible + commission.reversed + commission.failed);

  return {
    team: {
      l1,
      l2,
      l3,
      total: l1 + l2 + l3
    },
    totalRechargeCoins,
    totalRechargeCount,
    commission,
    commissionCount
  };
};

const getCommissionHistory = async (userId, filters = {}, page = 1, limit = 20) => {
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.max(1, Math.min(100, parseInt(limit, 10) || 20));
  const skip = (pageNum - 1) * limitNum;

  const query = { beneficiaryId: userId };
  if (filters.status) query.status = filters.status;
  if (filters.level) query.level = Number(filters.level);

  const [total, commissions, totals] = await Promise.all([
    ReferralCommission.countDocuments(query),
    ReferralCommission.find(query)
      .populate('sourceUserId', 'name phone')
      .populate('paymentOrderId', 'coins amountInRupees paidAt')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .lean(),
    ReferralCommission.aggregate([
      { $match: { beneficiaryId: userId } },
      { $group: { _id: '$status', totalCoins: { $sum: '$commissionCoins' }, count: { $sum: 1 } } }
    ])
  ]);

  const summary = { credited: 0, ineligible: 0, reversed: 0, failed: 0, processing: 0 };
  for (const row of totals) {
    if (summary[row._id] !== undefined) summary[row._id] = round2(row.totalCoins || 0);
  }

  return {
    commissions: commissions.map((row) => ({
      ...row,
      sourceUser: row.sourceUserId
        ? {
            name: maskName(row.sourceUserId.name),
            phone: maskPhone(row.sourceUserId.phone)
          }
        : null,
      sourceUserId: row.sourceUserId?._id || row.sourceUserId,
      paymentOrder: row.paymentOrderId || null,
      paymentOrderId: row.paymentOrderId?._id || row.paymentOrderId
    })),
    summary,
    pagination: {
      total,
      page: pageNum,
      pages: Math.ceil(total / limitNum) || 1
    }
  };
};

const getPublicReferralConfig = async () => {
  const policy = await require('./policyService').getPolicy();
  return {
    enabled: policy.referral.enabled,
    levels: {
      l1: policy.referral.levels.l1,
      l2: policy.referral.levels.l2,
      l3: policy.referral.levels.l3
    },
    minRechargeCoins: policy.referral.minRechargeCoins,
    minCommissionCoins: policy.referral.minCommissionCoins,
    wallet: {
      minWithdrawalCoins: policy.wallet.minWithdrawalCoins,
      maxWithdrawalCoins: policy.wallet.maxWithdrawalCoins
    }
  };
};

module.exports = {
  normalizeCode,
  generateUniqueCode,
  ensureReferralCode,
  resolveReferrer,
  hasSuccessfulRecharge,
  buildAncestors,
  createReferralRelation,
  bindReferral,
  maskName,
  maskPhone,
  getTeam,
  getStats,
  getCommissionHistory,
  getPublicReferralConfig
};
