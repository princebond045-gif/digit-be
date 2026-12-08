const PlatformConfig = require('../models/PlatformConfig');
const ApiError = require('../utils/ApiError');
const { round2 } = require('../utils/money');
const { logAdminAction } = require('./auditService');

const DEFAULT_POLICY = {
  key: 'wallet_referral',
  referral: {
    enabled: true,
    levels: { l1: 25, l2: 10, l3: 5 },
    minRechargeCoins: 1,
    minCommissionCoins: 1,
    maxCommissionPerTxnCoins: 0,
    commissionOnAdminRecharge: false
  },
  wallet: {
    minWithdrawalCoins: 100,
    maxWithdrawalCoins: 10000
  },
  version: 1
};

const getPolicy = async () => {
  const { key, ...defaults } = DEFAULT_POLICY;
  return PlatformConfig.findOneAndUpdate(
    { key },
    { $setOnInsert: defaults },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
};

const toNumber = (value, fallback) => {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
};

const validatePolicyInput = (payload = {}, current = null) => {
  const referral = payload.referral || {};
  const wallet = payload.wallet || {};

  const l1 = toNumber(referral.levels?.l1, current?.referral?.levels?.l1 ?? 25);
  const l2 = toNumber(referral.levels?.l2, current?.referral?.levels?.l2 ?? 10);
  const l3 = toNumber(referral.levels?.l3, current?.referral?.levels?.l3 ?? 5);

  for (const [name, value] of [['L1', l1], ['L2', l2], ['L3', l3]]) {
    if (value < 0 || value > 100) {
      throw new ApiError(400, `${name} commission must be between 0 and 100 percent`);
    }
  }

  const minRechargeCoins = toNumber(referral.minRechargeCoins, current?.referral?.minRechargeCoins ?? 1);
  const minCommissionCoins = toNumber(referral.minCommissionCoins, current?.referral?.minCommissionCoins ?? 1);
  const maxCommissionPerTxnCoins = toNumber(
    referral.maxCommissionPerTxnCoins,
    current?.referral?.maxCommissionPerTxnCoins ?? 0
  );
  const minWithdrawalCoins = toNumber(
    wallet.minWithdrawalCoins,
    current?.wallet?.minWithdrawalCoins ?? 100
  );
  const maxWithdrawalCoins = toNumber(
    wallet.maxWithdrawalCoins,
    current?.wallet?.maxWithdrawalCoins ?? 10000
  );

  if (minRechargeCoins < 0) throw new ApiError(400, 'Minimum recharge cannot be negative');
  if (minCommissionCoins < 0) throw new ApiError(400, 'Minimum commission cannot be negative');
  if (maxCommissionPerTxnCoins < 0) throw new ApiError(400, 'Maximum commission per recharge cannot be negative');
  if (minWithdrawalCoins < 1) throw new ApiError(400, 'Minimum withdrawal must be at least 1 coin');
  if (maxWithdrawalCoins < minWithdrawalCoins) {
    throw new ApiError(400, 'Maximum withdrawal must be greater than or equal to minimum withdrawal');
  }

  return {
    referral: {
      enabled: referral.enabled !== undefined ? Boolean(referral.enabled) : (current?.referral?.enabled ?? true),
      levels: { l1: round2(l1), l2: round2(l2), l3: round2(l3) },
      minRechargeCoins: round2(minRechargeCoins),
      minCommissionCoins: round2(minCommissionCoins),
      maxCommissionPerTxnCoins: round2(maxCommissionPerTxnCoins),
      commissionOnAdminRecharge:
        referral.commissionOnAdminRecharge !== undefined
          ? Boolean(referral.commissionOnAdminRecharge)
          : (current?.referral?.commissionOnAdminRecharge ?? false)
    },
    wallet: {
      minWithdrawalCoins: round2(minWithdrawalCoins),
      maxWithdrawalCoins: round2(maxWithdrawalCoins)
    }
  };
};

const updatePolicy = async (payload, admin, reason = '', req = null) => {
  const current = await getPolicy();
  const before = {
    referral: current.referral.toObject ? current.referral.toObject() : current.referral,
    wallet: current.wallet.toObject ? current.wallet.toObject() : current.wallet,
    version: current.version
  };

  const validated = validatePolicyInput(payload, current);

  current.referral = validated.referral;
  current.wallet = validated.wallet;
  current.version = (current.version || 1) + 1;
  current.updatedBy = admin?._id || null;
  await current.save();

  const after = {
    referral: current.referral.toObject ? current.referral.toObject() : current.referral,
    wallet: current.wallet.toObject ? current.wallet.toObject() : current.wallet,
    version: current.version
  };

  await logAdminAction({
    admin,
    action: 'POLICY_UPDATE',
    entityType: 'PlatformConfig',
    entityId: current._id,
    before,
    after,
    reason,
    req
  });

  return current;
};

module.exports = { getPolicy, updatePolicy, validatePolicyInput, DEFAULT_POLICY };
