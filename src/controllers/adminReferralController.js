const mongoose = require('mongoose');
const User = require('../models/User');
const PaymentOrder = require('../models/PaymentOrder');
const ReferralCommission = require('../models/ReferralCommission');
const ReferralRelation = require('../models/ReferralRelation');
const Transaction = require('../models/Transaction');
const Withdrawal = require('../models/Withdrawal');
const ApiResponse = require('../utils/ApiResponse');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { REFERRAL_COMMISSION_STATUS, TRANSACTION_TYPES } = require('../constants');
const { round2 } = require('../utils/money');
const referralService = require('../services/referralService');
const commissionService = require('../services/commissionService');
const policyService = require('../services/policyService');
const auditService = require('../services/auditService');
const walletService = require('../services/walletService');

const parsePage = (value, fallback = 1) => Math.max(1, parseInt(value, 10) || fallback);
const parseLimit = (value, fallback = 50) =>
  Math.max(1, Math.min(200, parseInt(value, 10) || fallback));

const statusSummary = (rows = []) => {
  const summary = {
    total: 0,
    totalCoins: 0,
    credited: 0,
    creditedCoins: 0,
    ineligible: 0,
    ineligibleCoins: 0,
    reversed: 0,
    reversedCoins: 0,
    failed: 0,
    failedCoins: 0,
    processing: 0,
    processingCoins: 0
  };

  for (const row of rows) {
    const count = row.count || 0;
    const coins = round2(row.totalCoins || 0);
    summary.total += count;
    summary.totalCoins = round2(summary.totalCoins + coins);
    if (summary[row._id] !== undefined) {
      summary[row._id] = count;
      summary[`${row._id}Coins`] = coins;
    }
  }

  return summary;
};

// @desc    Referral + commission dashboard overview
// @route   GET /api/v1/admin/referrals/overview
const getReferralOverview = asyncHandler(async (req, res) => {
  const [
    totalUsers,
    referredUsers,
    referrerIds,
    rechargeAgg,
    commissionAgg,
    levelAgg,
    recentCommissions,
    topReferrers,
    policy,
    withdrawalAgg
  ] = await Promise.all([
    User.countDocuments({ role: 'user' }),
    User.countDocuments({ referredBy: { $ne: null } }),
    User.distinct('referredBy', { referredBy: { $ne: null } }),
    PaymentOrder.aggregate([
      { $match: { status: 'paid' } },
      { $group: { _id: null, totalCoins: { $sum: '$coins' }, count: { $sum: 1 } } }
    ]),
    ReferralCommission.aggregate([
      { $group: { _id: '$status', totalCoins: { $sum: '$commissionCoins' }, count: { $sum: 1 } } }
    ]),
    ReferralCommission.aggregate([
      {
        $group: {
          _id: { level: '$level', status: '$status' },
          totalCoins: { $sum: '$commissionCoins' },
          count: { $sum: 1 }
        }
      }
    ]),
    ReferralCommission.find()
      .populate('beneficiaryId', 'name phone referralCode')
      .populate('sourceUserId', 'name phone')
      .sort({ createdAt: -1 })
      .limit(10)
      .lean(),
    ReferralCommission.aggregate([
      { $match: { status: REFERRAL_COMMISSION_STATUS.CREDITED } },
      { $group: { _id: '$beneficiaryId', totalCoins: { $sum: '$commissionCoins' }, count: { $sum: 1 } } },
      { $sort: { totalCoins: -1 } },
      { $limit: 10 },
      {
        $lookup: {
          from: 'users',
          localField: '_id',
          foreignField: '_id',
          as: 'user'
        }
      },
      { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
      {
        $project: {
          _id: 1,
          totalCoins: 1,
          count: 1,
          name: '$user.name',
          phone: '$user.phone',
          referralCode: '$user.referralCode',
          isActive: '$user.isActive'
        }
      }
    ]),
    policyService.getPolicy(),
    Withdrawal.aggregate([
      { $group: { _id: '$status', totalCoins: { $sum: '$amount' }, count: { $sum: 1 } } }
    ])
  ]);

  const recharge = rechargeAgg[0] || { totalCoins: 0, count: 0 };
  const commission = statusSummary(commissionAgg);
  const levels = { 1: { count: 0, coins: 0, credited: 0, creditedCoins: 0 }, 2: { count: 0, coins: 0, credited: 0, creditedCoins: 0 }, 3: { count: 0, coins: 0, credited: 0, creditedCoins: 0 } };

  for (const row of levelAgg) {
    const level = row._id.level;
    if (!levels[level]) continue;
    levels[level].count += row.count || 0;
    levels[level].coins = round2(levels[level].coins + (row.totalCoins || 0));
    if (row._id.status === REFERRAL_COMMISSION_STATUS.CREDITED) {
      levels[level].credited += row.count || 0;
      levels[level].creditedCoins = round2(levels[level].creditedCoins + (row.totalCoins || 0));
    }
  }

  const withdrawals = { total: 0, pending: 0, completed: 0, rejected: 0 };
  for (const row of withdrawalAgg) {
    withdrawals.total += row.count || 0;
    if (row._id) withdrawals[row._id] = row.count || 0;
  }

  res.status(200).json(
    new ApiResponse(
      200,
      {
        kpis: {
          totalUsers,
          totalReferrers: referrerIds.length,
          referredUsers,
          referralConversionPercent: totalUsers > 0 ? round2((referredUsers / totalUsers) * 100) : 0,
          totalRechargeCoins: round2(recharge.totalCoins || 0),
          totalRechargeCount: recharge.count || 0,
          totalCommissionCoins: commission.totalCoins,
          totalCommissionCount: commission.total,
          creditedCommissionCoins: commission.creditedCoins,
          ineligibleCommissionCoins: commission.ineligibleCoins,
          reversedCommissionCoins: commission.reversedCoins,
          commissionToRechargePercent:
            recharge.totalCoins > 0 ? round2((commission.totalCoins / recharge.totalCoins) * 100) : 0,
          totalWithdrawals: withdrawals.total
        },
        commission,
        withdrawals,
        levels,
        topReferrers,
        recentCommissions,
        settings: {
          referral: policy.referral,
          wallet: policy.wallet,
          version: policy.version
        }
      },
      'Referral overview retrieved'
    )
  );
});

// @desc    Admin referral users list
// @route   GET /api/v1/admin/referrals/users
const getReferralUsers = asyncHandler(async (req, res) => {
  const { search = '', hasReferrer = '', isActive = '', page = 1, limit = 50 } = req.query;
  const pageNum = parsePage(page);
  const limitNum = parseLimit(limit);
  const skip = (pageNum - 1) * limitNum;

  const query = {};
  if (search) {
    query.$or = [
      { name: { $regex: search, $options: 'i' } },
      { phone: { $regex: search, $options: 'i' } },
      { referralCode: { $regex: search, $options: 'i' } }
    ];
  }
  if (hasReferrer === 'yes') query.referredBy = { $ne: null };
  if (hasReferrer === 'no') query.referredBy = null;
  if (isActive === 'true') query.isActive = true;
  if (isActive === 'false') query.isActive = false;

  const [total, users] = await Promise.all([
    User.countDocuments(query),
    User.find(query)
      .select(
        'name phone email role walletBalance referralCode referredBy isActive commissionEligible riskStatus createdAt'
      )
      .populate('referredBy', 'name phone referralCode')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .lean()
  ]);

  const userIds = users.map((user) => user._id);
  let directMap = new Map();
  let commissionMap = new Map();
  let rechargeMap = new Map();

  if (userIds.length > 0) {
    const [directRows, commissionRows, rechargeRows] = await Promise.all([
      User.aggregate([
        { $match: { referredBy: { $in: userIds } } },
        { $group: { _id: '$referredBy', count: { $sum: 1 } } }
      ]),
      ReferralCommission.aggregate([
        { $match: { beneficiaryId: { $in: userIds }, status: REFERRAL_COMMISSION_STATUS.CREDITED } },
        { $group: { _id: '$beneficiaryId', totalCoins: { $sum: '$commissionCoins' }, count: { $sum: 1 } } }
      ]),
      PaymentOrder.aggregate([
        { $match: { userId: { $in: userIds }, status: 'paid' } },
        { $group: { _id: '$userId', totalCoins: { $sum: '$coins' }, count: { $sum: 1 } } }
      ])
    ]);

    directMap = new Map(directRows.map((row) => [String(row._id), row.count]));
    commissionMap = new Map(commissionRows.map((row) => [String(row._id), row]));
    rechargeMap = new Map(rechargeRows.map((row) => [String(row._id), row]));
  }

  const data = users.map((user) => {
    const commission = commissionMap.get(String(user._id));
    const recharge = rechargeMap.get(String(user._id));
    return {
      ...user,
      directReferrals: directMap.get(String(user._id)) || 0,
      commissionEarned: round2(commission?.totalCoins || 0),
      commissionCount: commission?.count || 0,
      rechargeCoins: round2(recharge?.totalCoins || 0),
      rechargeCount: recharge?.count || 0
    };
  });

  res.status(200).json(
    new ApiResponse(
      200,
      {
        users: data,
        pagination: {
          total,
          page: pageNum,
          pages: Math.ceil(total / limitNum) || 1
        }
      },
      'Referral users retrieved'
    )
  );
});

// @desc    Get a user's 3-level referral tree
// @route   GET /api/v1/admin/referrals/tree/:userId
const getReferralTree = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(userId)) {
    throw new ApiError(400, 'Invalid user id');
  }

  const user = await User.findById(userId)
    .select('name phone referralCode referredBy isActive commissionEligible createdAt')
    .populate('referredBy', 'name phone referralCode')
    .lean();

  if (!user) throw new ApiError(404, 'User not found');

  const [l1, l2, l3] = await Promise.all([
    User.find({ referredBy: user._id })
      .select('name phone referralCode isActive createdAt')
      .sort({ createdAt: -1 })
      .lean(),
    User.find({ referralAncestors: { $elemMatch: { userId: user._id, level: 2 } } })
      .select('name phone referralCode isActive createdAt')
      .sort({ createdAt: -1 })
      .lean(),
    User.find({ referralAncestors: { $elemMatch: { userId: user._id, level: 3 } } })
      .select('name phone referralCode isActive createdAt')
      .sort({ createdAt: -1 })
      .lean()
  ]);

  res.status(200).json(
    new ApiResponse(
      200,
      {
        user,
        levels: {
          1: l1,
          2: l2,
          3: l3
        },
        counts: { l1: l1.length, l2: l2.length, l3: l3.length, total: l1.length + l2.length + l3.length }
      },
      'Referral tree retrieved'
    )
  );
});

// @desc    Commission ledger with filters
// @route   GET /api/v1/admin/referrals/commissions
const getCommissions = asyncHandler(async (req, res) => {
  const {
    status = '',
    level = '',
    beneficiary = '',
    source = '',
    from = '',
    to = '',
    page = 1,
    limit = 50
  } = req.query;
  const pageNum = parsePage(page);
  const limitNum = parseLimit(limit);
  const skip = (pageNum - 1) * limitNum;

  const query = {};
  if (status) query.status = status;
  if (level) query.level = Number(level);

  if (beneficiary) {
    const users = await User.find({
      $or: [
        { name: { $regex: beneficiary, $options: 'i' } },
        { phone: { $regex: beneficiary, $options: 'i' } },
        { referralCode: { $regex: beneficiary, $options: 'i' } }
      ]
    }).select('_id').lean();
    query.beneficiaryId = { $in: users.map((user) => user._id) };
  }

  if (source) {
    const users = await User.find({
      $or: [
        { name: { $regex: source, $options: 'i' } },
        { phone: { $regex: source, $options: 'i' } },
        { referralCode: { $regex: source, $options: 'i' } }
      ]
    }).select('_id').lean();
    query.sourceUserId = { $in: users.map((user) => user._id) };
  }

  if (from || to) {
    query.createdAt = {};
    if (from) query.createdAt.$gte = new Date(from);
    if (to) {
      const end = new Date(to);
      end.setHours(23, 59, 59, 999);
      query.createdAt.$lte = end;
    }
  }

  const [total, commissions, totals] = await Promise.all([
    ReferralCommission.countDocuments(query),
    ReferralCommission.find(query)
      .populate('beneficiaryId', 'name phone referralCode isActive')
      .populate('sourceUserId', 'name phone referralCode')
      .populate('paymentOrderId', 'coins amountInRupees status paidAt')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .lean(),
    ReferralCommission.aggregate([
      { $match: query },
      { $group: { _id: '$status', totalCoins: { $sum: '$commissionCoins' }, count: { $sum: 1 } } }
    ])
  ]);

  res.status(200).json(
    new ApiResponse(
      200,
      {
        commissions,
        summary: statusSummary(totals),
        pagination: {
          total,
          page: pageNum,
          pages: Math.ceil(total / limitNum) || 1
        }
      },
      'Commission ledger retrieved'
    )
  );
});

// @desc    Approve an ineligible/failed commission after the beneficiary becomes active
// @route   POST /api/v1/admin/referrals/commissions/:id/approve
const approveCommission = asyncHandler(async (req, res) => {
  const { reason = '' } = req.body;
  const commission = await commissionService.approveCommission(req.params.id, req.user, reason, req);
  res.status(200).json(new ApiResponse(200, commission, 'Commission approved and credited'));
});

// @desc    Reverse a credited commission
// @route   POST /api/v1/admin/referrals/commissions/:id/reverse
const reverseCommission = asyncHandler(async (req, res) => {
  const { reason = '' } = req.body;
  if (!reason.trim()) throw new ApiError(400, 'A reason is required to reverse a commission');
  const commission = await commissionService.reverseCommission(req.params.id, req.user, reason, req);
  res.status(200).json(new ApiResponse(200, commission, 'Commission reversed'));
});

// @desc    Recharge orders with commission summary
// @route   GET /api/v1/admin/recharges
const getRecharges = asyncHandler(async (req, res) => {
  const {
    status = '',
    commissionStatus = '',
    search = '',
    userId = '',
    from = '',
    to = '',
    page = 1,
    limit = 50
  } = req.query;
  const pageNum = parsePage(page);
  const limitNum = parseLimit(limit);
  const skip = (pageNum - 1) * limitNum;

  const query = {};
  if (status) query.status = status;
  if (commissionStatus) query.commissionStatus = commissionStatus;
  if (userId && mongoose.Types.ObjectId.isValid(userId)) query.userId = userId;

  if (search) {
    const users = await User.find({
      $or: [
        { name: { $regex: search, $options: 'i' } },
        { phone: { $regex: search, $options: 'i' } },
        { referralCode: { $regex: search, $options: 'i' } }
      ]
    }).select('_id').lean();
    const or = [
      { userId: { $in: users.map((user) => user._id) } },
      { qfixReference: { $regex: search, $options: 'i' } },
      { razorpayOrderId: { $regex: search, $options: 'i' } },
      { qfixPaymentId: { $regex: search, $options: 'i' } }
    ];
    if (mongoose.Types.ObjectId.isValid(search)) or.push({ _id: search });
    query.$or = or;
  }

  if (from || to) {
    query.createdAt = {};
    if (from) query.createdAt.$gte = new Date(from);
    if (to) {
      const end = new Date(to);
      end.setHours(23, 59, 59, 999);
      query.createdAt.$lte = end;
    }
  }

  const [total, orders, totals, pendingManualCount] = await Promise.all([
    PaymentOrder.countDocuments(query),
    PaymentOrder.find(query)
      .populate('userId', 'name phone referralCode walletBalance')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .lean(),
    PaymentOrder.aggregate([
      { $match: query },
      {
        $group: {
          _id: null,
          totalCoins: { $sum: '$coins' },
          count: { $sum: 1 }
        }
      }
    ]),
    PaymentOrder.countDocuments({ status: 'pending_approval' })
  ]);

  const orderIds = orders.map((order) => order._id);
  let commissionMap = new Map();
  if (orderIds.length > 0) {
    const rows = await ReferralCommission.aggregate([
      { $match: { paymentOrderId: { $in: orderIds } } },
      {
        $group: {
          _id: '$paymentOrderId',
          count: { $sum: 1 },
          totalCoins: { $sum: '$commissionCoins' },
          credited: {
            $sum: { $cond: [{ $eq: ['$status', REFERRAL_COMMISSION_STATUS.CREDITED] }, 1, 0] }
          }
        }
      }
    ]);
    commissionMap = new Map(rows.map((row) => [String(row._id), row]));
  }

  const data = orders.map((order) => {
    const commission = commissionMap.get(String(order._id));
    return {
      ...order,
      commissionCount: commission?.count || 0,
      commissionCoins: round2(commission?.totalCoins || 0),
      creditedCommissionCount: commission?.credited || 0
    };
  });

  res.status(200).json(
    new ApiResponse(
      200,
      {
        orders: data,
        pendingManualCount,
        totals: {
          count: totals[0]?.count || 0,
          totalCoins: round2(totals[0]?.totalCoins || 0)
        },
        pagination: {
          total,
          page: pageNum,
          pages: Math.ceil(total / limitNum) || 1
        }
      },
      'Recharge orders retrieved'
    )
  );
});

// @desc    Recharge order detail with commission rows
// @route   GET /api/v1/admin/recharges/:id
const getRechargeDetail = asyncHandler(async (req, res) => {
  const order = await PaymentOrder.findById(req.params.id)
    .populate('userId', 'name phone email referralCode walletBalance isActive commissionEligible')
    .populate('referredBy', 'name phone referralCode')
    .lean();

  if (!order) throw new ApiError(404, 'Recharge order not found');

  const [commissionData, transactions] = await Promise.all([
    commissionService.getOrderCommissionSummary(order._id),
    Transaction.find({
      $or: [
        { referenceId: order._id, referenceType: 'PaymentOrder' },
        { 'metadata.paymentOrderId': order._id }
      ]
    })
      .sort({ createdAt: -1 })
      .lean()
  ]);

  res.status(200).json(
    new ApiResponse(
      200,
      { order, commissions: commissionData.rows, commissionSummary: commissionData.summary, transactions },
      'Recharge detail retrieved'
    )
  );
});

// @desc    Mark a recharge refunded and reverse commissions
// @route   POST /api/v1/admin/recharges/:id/refund
const refundRecharge = asyncHandler(async (req, res) => {
  const { reason = '' } = req.body;
  if (!reason.trim()) throw new ApiError(400, 'A reason is required to refund a recharge');

  const order = await PaymentOrder.findById(req.params.id);
  if (!order) throw new ApiError(404, 'Recharge order not found');
  if (order.status !== 'paid') {
    throw new ApiError(400, `Only paid recharges can be refunded. Current status: ${order.status}`);
  }

  const user = await User.findById(order.userId);
  if (!user) throw new ApiError(404, 'User not found');
  if (round2(user.walletBalance) < round2(order.coins)) {
    throw new ApiError(
      400,
      `User has insufficient balance to refund this recharge. Available: ${user.walletBalance}, required: ${order.coins}`
    );
  }

  const before = order.toObject();

  const reversal = await commissionService.reverseForOrder(order._id, req.user, reason, req);

  if (reversal.skipped > 0) {
    throw new ApiError(
      400,
      `Refund aborted: ${reversal.skipped} commission reversal(s) failed. Fix beneficiary wallets and retry.`
    );
  }

  await walletService.debitUser({
    userId: order.userId,
    amount: order.coins,
    type: TRANSACTION_TYPES.REFUND,
    source: 'recharge',
    description: `Recharge refunded by admin: ₹${order.amountInRupees}`,
    referenceId: order._id,
    referenceType: 'PaymentOrder',
    idempotencyKey: `recharge-refund:${order._id}`,
    createdBy: 'admin',
    adminId: req.user._id,
    metadata: {
      reason,
      qfixReference: order.qfixReference || order.razorpayOrderId,
      razorpayOrderId: order.razorpayOrderId
    }
  });

  order.status = 'refunded';
  order.creditStatus = 'refunded';
  if (reversal.reversed > 0) order.commissionStatus = 'reversed';
  order.refundedAt = new Date();
  await order.save();

  await auditService.logAdminAction({
    admin: req.user,
    action: 'RECHARGE_REFUND',
    entityType: 'PaymentOrder',
    entityId: order._id,
    before,
    after: order.toObject(),
    reason,
    req
  });

  res.status(200).json(new ApiResponse(200, order, 'Recharge refunded and commissions reversed'));
});

// @desc    Approve a manual UPI/QR recharge request, credit wallet, and process referral commissions
// @route   POST /api/v1/admin/recharges/:id/approve
const approveManualRecharge = asyncHandler(async (req, res) => {
  const { adminNote = '' } = req.body;
  const order = await PaymentOrder.findOneAndUpdate(
    { _id: req.params.id, status: 'pending_approval' },
    { $set: { status: 'processing' } },
    { new: true }
  );

  if (!order) {
    const existing = await PaymentOrder.findById(req.params.id).lean();
    if (!existing) throw new ApiError(404, 'Recharge order not found');
    throw new ApiError(400, `Cannot approve recharge in status: ${existing.status}`);
  }

  try {
    const { user, transaction } = await walletService.creditUser({
      userId: order.userId,
      amount: order.coins,
      type: TRANSACTION_TYPES.MANUAL_TOPUP,
      source: 'recharge',
      description: `Manual UPI Recharge Approved: ₹${order.amountInRupees} (+${order.coins} Cash)`,
      referenceId: order._id,
      referenceType: 'PaymentOrder',
      idempotencyKey: `recharge:${order._id}`,
      createdBy: 'admin',
      adminId: req.user._id,
      metadata: {
        gateway: order.gateway || 'manual_upi',
        utrNumber: order.utrNumber || '',
        reference: order.qfixReference || order.razorpayOrderId
      }
    });

    const updatedOrder = await PaymentOrder.findByIdAndUpdate(
      order._id,
      {
        $set: {
          status: 'paid',
          creditStatus: 'credited',
          paidAt: new Date(),
          creditedAt: new Date(),
          reviewedBy: req.user._id,
          reviewedAt: new Date(),
          adminNote: typeof adminNote === 'string' && adminNote.trim() ? adminNote.trim() : 'Approved by Admin',
          totalCoins: round2((order.coins || 0) + (order.bonusCoins || 0)),
          commissionBaseCoins: order.coins,
          commissionStatus: 'pending'
        }
      },
      { new: true }
    );

    const commissionSummary = await commissionService.processRechargeCommissions(updatedOrder);
    const finalOrder = await commissionService.updateOrderCommissionStatus(updatedOrder, commissionSummary);

    await auditService.logAdminAction({
      admin: req.user,
      action: 'MANUAL_RECHARGE_APPROVED',
      entityType: 'PaymentOrder',
      entityId: order._id,
      before: { status: 'pending_approval', creditStatus: 'pending' },
      after: {
        status: finalOrder.status,
        creditStatus: finalOrder.creditStatus,
        coins: finalOrder.coins,
        adminNote: finalOrder.adminNote
      },
      reason: finalOrder.adminNote,
      req
    });

    res.status(200).json(
      new ApiResponse(
        200,
        {
          order: finalOrder,
          walletBalance: user?.walletBalance,
          transaction,
          commissions: commissionSummary
        },
        `Recharge approved and ₹${order.coins} cash credited to user wallet.`
      )
    );
  } catch (err) {
    await PaymentOrder.findByIdAndUpdate(order._id, {
      $set: { status: 'pending_approval' }
    });
    throw err;
  }
});

// @desc    Reject a manual UPI/QR recharge request
// @route   POST /api/v1/admin/recharges/:id/reject
const rejectManualRecharge = asyncHandler(async (req, res) => {
  const { reason = '' } = req.body;
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (!cleanReason) {
    throw new ApiError(400, 'Please provide a reason for rejecting this recharge');
  }

  const order = await PaymentOrder.findOneAndUpdate(
    { _id: req.params.id, status: 'pending_approval' },
    {
      $set: {
        status: 'rejected',
        creditStatus: 'failed',
        reviewedBy: req.user._id,
        reviewedAt: new Date(),
        adminNote: cleanReason
      }
    },
    { new: true }
  );

  if (!order) {
    const existing = await PaymentOrder.findById(req.params.id).lean();
    if (!existing) throw new ApiError(404, 'Recharge order not found');
    throw new ApiError(400, `Cannot reject recharge in status: ${existing.status}`);
  }

  await auditService.logAdminAction({
    admin: req.user,
    action: 'MANUAL_RECHARGE_REJECTED',
    entityType: 'PaymentOrder',
    entityId: order._id,
    before: { status: 'pending_approval' },
    after: { status: 'rejected', adminNote: cleanReason },
    reason: cleanReason,
    req
  });

  res.status(200).json(new ApiResponse(200, order, 'Manual recharge request rejected'));
});

// @desc    Get referral + wallet settings
// @route   GET /api/v1/admin/referral-settings
const getReferralSettings = asyncHandler(async (req, res) => {
  const policy = await policyService.getPolicy();
  res.status(200).json(new ApiResponse(200, policy, 'Referral settings retrieved'));
});

// @desc    Update referral + wallet settings
// @route   PUT /api/v1/admin/referral-settings
const updateReferralSettings = asyncHandler(async (req, res) => {
  const { reason = '' } = req.body;
  const policy = await policyService.updatePolicy(req.body, req.user, reason, req);
  res.status(200).json(new ApiResponse(200, policy, 'Referral settings updated'));
});

// @desc    Admin audit logs
// @route   GET /api/v1/admin/audit-logs
const getAuditLogs = asyncHandler(async (req, res) => {
  const data = await auditService.listAuditLogs(req.query);
  res.status(200).json(new ApiResponse(200, data, 'Audit logs retrieved'));
});

// @desc    Full user 360 view
// @route   GET /api/v1/admin/users/:id/360
const getUser360 = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) throw new ApiError(400, 'Invalid user id');

  const user = await User.findById(id)
    .select('-password')
    .populate('referredBy', 'name phone referralCode')
    .lean();
  if (!user) throw new ApiError(404, 'User not found');

  const [relation, directReferrals, ancestors, commissions, recharges, transactions, withdrawals] =
    await Promise.all([
      ReferralRelation.findOne({ userId: id }).lean(),
      User.find({ referredBy: id })
        .select('name phone referralCode isActive createdAt')
        .sort({ createdAt: -1 })
        .limit(20)
        .lean(),
      User.find({ _id: { $in: (user.referralAncestors || []).map((ancestor) => ancestor.userId) } })
        .select('name phone referralCode isActive')
        .lean(),
      ReferralCommission.find({ beneficiaryId: id })
        .populate('sourceUserId', 'name phone referralCode')
        .sort({ createdAt: -1 })
        .limit(20)
        .lean(),
      PaymentOrder.find({ userId: id }).sort({ createdAt: -1 }).limit(20).lean(),
      Transaction.find({ userId: id }).sort({ createdAt: -1 }).limit(30).lean(),
      Withdrawal.find({ userId: id }).sort({ createdAt: -1 }).limit(20).lean()
    ]);

  const ancestorMap = new Map(
    (user.referralAncestors || []).map((ancestor) => [String(ancestor.userId), ancestor.level])
  );
  const ancestorData = ancestors
    .map((ancestor) => ({ ...ancestor, level: ancestorMap.get(String(ancestor._id)) || null }))
    .sort((a, b) => (a.level || 99) - (b.level || 99));

  res.status(200).json(
    new ApiResponse(
      200,
      {
        user,
        relation,
        directReferrals,
        ancestors: ancestorData,
        commissions,
        recharges,
        transactions,
        withdrawals
      },
      'User 360 retrieved'
    )
  );
});

// @desc    Update user active / commission eligibility / risk status
// @route   PATCH /api/v1/admin/users/:id/status
const updateUserStatus = asyncHandler(async (req, res) => {
  const { isActive, commissionEligible, riskStatus, reason = '' } = req.body;
  const user = await User.findById(req.params.id);
  if (!user) throw new ApiError(404, 'User not found');

  const before = {
    isActive: user.isActive,
    commissionEligible: user.commissionEligible,
    riskStatus: user.riskStatus
  };

  if (isActive !== undefined) user.isActive = Boolean(isActive);
  if (commissionEligible !== undefined) user.commissionEligible = Boolean(commissionEligible);
  if (riskStatus !== undefined) {
    if (!['clear', 'watch', 'blocked'].includes(riskStatus)) {
      throw new ApiError(400, 'Invalid risk status');
    }
    user.riskStatus = riskStatus;
  }
  await user.save();

  await auditService.logAdminAction({
    admin: req.user,
    action: 'USER_STATUS_UPDATE',
    entityType: 'User',
    entityId: user._id,
    before,
    after: {
      isActive: user.isActive,
      commissionEligible: user.commissionEligible,
      riskStatus: user.riskStatus
    },
    reason,
    req
  });

  res.status(200).json(
    new ApiResponse(
      200,
      {
        _id: user._id,
        isActive: user.isActive,
        commissionEligible: user.commissionEligible,
        riskStatus: user.riskStatus
      },
      'User status updated'
    )
  );
});

module.exports = {
  getReferralOverview,
  getReferralUsers,
  getReferralTree,
  getCommissions,
  approveCommission,
  reverseCommission,
  getRecharges,
  getRechargeDetail,
  approveManualRecharge,
  rejectManualRecharge,
  refundRecharge,
  getReferralSettings,
  updateReferralSettings,
  getAuditLogs,
  getUser360,
  updateUserStatus
};
