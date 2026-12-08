const User = require('../models/User');
const Transaction = require('../models/Transaction');
const Withdrawal = require('../models/Withdrawal');
const PaymentOrder = require('../models/PaymentOrder');
const ReferralCommission = require('../models/ReferralCommission');
const Setting = require('../models/Setting');
const ApiResponse = require('../utils/ApiResponse');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const config = require('../config/config');
const {
  TRANSACTION_TYPES,
  WITHDRAWAL_STATUS,
  PAYOUT_METHODS,
  REFERRAL_COMMISSION_STATUS
} = require('../constants');
const { round2 } = require('../utils/money');
const {
  isUsableUrl,
  getBackendBaseUrl,
  getClientBaseUrl
} = require('../utils/urlHelper');
const { getPolicy } = require('../services/policyService');
const walletService = require('../services/walletService');
const commissionService = require('../services/commissionService');
const { emitAdminAlert } = require('../services/socketService');
const { normalizeBase64Image, fileToBase64DataUrl } = require('../middleware/uploadMiddleware');
const {
  isQfixConfigured,
  assertQfixConfigured,
  buildInitiatePayload,
  buildPaymentUrl,
  decryptPayload,
  parsePipe,
  fetchTransactionStatus
} = require('../config/qfix');

const getQfixCallbackUrl = (req) => {
  const configured = isUsableUrl(process.env.QFIX_CALLBACK_URL);
  if (configured) return configured;
  const backendUrl = getBackendBaseUrl(req);
  return backendUrl
    ? `${backendUrl}/api/v1/wallet/qfix/callback`
    : 'http://localhost:5005/api/v1/wallet/qfix/callback';
};

// Generate clean alphanumeric reference <= 45 chars
const generateReference = (prefix = 'DGTOPUP') => {
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = Math.random().toString(36).substring(2, 8).toUpperCase();
  return `${prefix}${timestamp}${random}`;
};

const findOrderByReference = async (reference) => {
  if (!reference) return null;
  return PaymentOrder.findOne({
    $or: [{ qfixReference: reference }, { razorpayOrderId: reference }]
  });
};

// Credit coins for a successfully paid order exactly once and process commissions.
const creditPaidOrder = async (paymentOrder, { paymentId = '', paymentMode = '' } = {}) => {
  let order = paymentOrder;

  if (order.status === 'paid') {
    if (order.commissionStatus === 'pending') {
      const recoveredSummary = await commissionService.processRechargeCommissions(order);
      await commissionService.updateOrderCommissionStatus(order, recoveredSummary);
    }
    const user = await User.findById(order.userId);
    return {
      user,
      coinsAdded: order.coins,
      alreadyCredited: true
    };
  }

  if (['failed', 'refunded'].includes(order.status)) {
    throw new ApiError(400, `This payment order is ${order.status} and cannot be credited`);
  }

  // Atomically claim a newly created order so concurrent verify calls cannot double-credit.
  if (order.status === 'created') {
    const claimed = await PaymentOrder.findOneAndUpdate(
      { _id: order._id, status: 'created' },
      { $set: { status: 'processing', creditStatus: 'pending' } },
      { new: true }
    );

    if (claimed) {
      order = claimed;
    } else {
      order = await PaymentOrder.findById(order._id);
    }
  }

  const resolvedPaymentId = paymentId || order.qfixPaymentId || `qfix_${Date.now()}`;

  const { user, transaction, idempotent } = await walletService.creditUser({
    userId: order.userId,
    amount: order.coins,
    type: TRANSACTION_TYPES.QFIX_TOPUP,
    source: 'recharge',
    description: `QFix Top-Up: ₹${order.amountInRupees} (+${order.coins} Coins)`,
    referenceId: order._id,
    referenceType: 'PaymentOrder',
    idempotencyKey: `recharge:${order._id}`,
    metadata: {
      qfixReference: order.qfixReference || order.razorpayOrderId,
      qfixPaymentId: resolvedPaymentId,
      gateway: 'qfix'
    }
  });

  const updatedOrder = await PaymentOrder.findByIdAndUpdate(
    order._id,
    {
      $set: {
        status: 'paid',
        creditStatus: 'credited',
        gateway: 'qfix',
        paidAt: order.paidAt || new Date(),
        creditedAt: order.creditedAt || new Date(),
        qfixPaymentId: resolvedPaymentId,
        qfixPaymentMode: paymentMode || '',
        qfixReference: order.qfixReference || order.razorpayOrderId,
        totalCoins: round2((order.coins || 0) + (order.bonusCoins || 0)),
        commissionBaseCoins: order.coins,
        commissionStatus: 'pending'
      }
    },
    { new: true }
  );

  const commissionSummary = await commissionService.processRechargeCommissions(updatedOrder);
  const finalOrder = await commissionService.updateOrderCommissionStatus(updatedOrder, commissionSummary);

  return {
    user,
    transaction,
    idempotent: Boolean(idempotent),
    alreadyCredited: false,
    order: finalOrder,
    commissions: commissionSummary
  };
};

const getCommissionSummary = async (userId) => {
  const rows = await ReferralCommission.aggregate([
    { $match: { beneficiaryId: userId } },
    { $group: { _id: '$status', totalCoins: { $sum: '$commissionCoins' }, count: { $sum: 1 } } }
  ]);

  const summary = {
    credited: 0,
    ineligible: 0,
    reversed: 0,
    failed: 0,
    processing: 0,
    total: 0,
    count: 0
  };

  for (const row of rows) {
    const amount = round2(row.totalCoins || 0);
    if (summary[row._id] !== undefined) summary[row._id] = amount;
    summary.total = round2(summary.total + amount);
    summary.count += row.count || 0;
  }

  return summary;
};

// @desc    Get user wallet summary & balances
// @route   GET /api/v1/wallet
const getWallet = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id).select(
    'walletBalance name phone email payoutDetails referralCode referredBy isActive commissionEligible'
  );

  const betTypes = [
    TRANSACTION_TYPES.BET_PLACED,
    TRANSACTION_TYPES.CRASH_BET,
    TRANSACTION_TYPES.ROULETTE_BET,
    TRANSACTION_TYPES.COLOR_BET
  ];
  const winTypes = [
    TRANSACTION_TYPES.BET_WON,
    TRANSACTION_TYPES.CRASH_CASHOUT,
    TRANSACTION_TYPES.ROULETTE_WON,
    TRANSACTION_TYPES.COLOR_WON
  ];

  const [statsAgg, commission, policy, pendingWithdrawalAgg, wagering] = await Promise.all([
    Transaction.aggregate([
      {
        $match: {
          userId: user._id,
          // Legacy transactions predate the status field; treat them as posted.
          status: { $in: ['posted', null] },
          type: { $in: [...betTypes, ...winTypes] }
        }
      },
      {
        $group: {
          _id: null,
          totalWagered: {
            $sum: {
              $cond: [{ $in: ['$type', betTypes] }, { $abs: '$amount' }, 0]
            }
          },
          totalWon: {
            $sum: {
              $cond: [{ $in: ['$type', winTypes] }, '$amount', 0]
            }
          },
          totalBets: {
            $sum: { $cond: [{ $in: ['$type', betTypes] }, 1, 0] }
          }
        }
      }
    ]),
    getCommissionSummary(user._id),
    getPolicy(),
    Withdrawal.aggregate([
      { $match: { userId: user._id, status: WITHDRAWAL_STATUS.PENDING } },
      { $group: { _id: null, amount: { $sum: '$amount' }, count: { $sum: 1 } } }
    ]),
    walletService.getWageringStatus(user._id, user.walletBalance)
  ]);

  const stats = statsAgg[0] || { totalWagered: 0, totalWon: 0, totalBets: 0 };
  const pendingWithdrawal = {
    amount: round2(pendingWithdrawalAgg[0]?.amount || 0),
    count: pendingWithdrawalAgg[0]?.count || 0
  };

  res.status(200).json(
    new ApiResponse(
      200,
      {
        user,
        stats: {
          totalWagered: round2(stats.totalWagered || 0),
          totalWon: round2(stats.totalWon || 0),
          totalBets: stats.totalBets || 0
        },
        commission,
        pendingWithdrawal,
        wagering,
        limits: {
          minWithdrawalCoins: policy.wallet.minWithdrawalCoins,
          maxWithdrawalCoins: policy.wallet.maxWithdrawalCoins
        },
        config: {
          coinsPerInr: config.coinsPerInr,
          minWithdrawalCoins: policy.wallet.minWithdrawalCoins,
          maxWithdrawalCoins: policy.wallet.maxWithdrawalCoins,
          paymentGateway: 'qfix',
          qfixConfigured: isQfixConfigured()
        }
      },
      'Wallet details retrieved'
    )
  );
});

// @desc    Get user transaction ledger
// @route   GET /api/v1/wallet/transactions
const getTransactions = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page || '1', 10));
  const limit = Math.max(1, Math.min(100, parseInt(req.query.limit || '20', 10)));
  const skip = (page - 1) * limit;

  const query = { userId: req.user._id };
  if (req.query.type) query.type = req.query.type;
  if (req.query.status) query.status = req.query.status;
  // Legacy transactions predate the status field; treat them as posted.
  else query.status = { $in: ['posted', null] };

  const [total, transactions] = await Promise.all([
    Transaction.countDocuments(query),
    Transaction.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit)
  ]);

  res.status(200).json(
    new ApiResponse(
      200,
      {
        transactions,
        pagination: {
          total,
          page,
          pages: Math.ceil(total / limit) || 1
        }
      },
      'Transactions retrieved'
    )
  );
});

// @desc    Create QFix hosted checkout order for Top-Up
// @route   POST /api/v1/wallet/create-order
const createPaymentOrder = asyncHandler(async (req, res) => {
  const { amountInRupees } = req.body;
  const inr = parseFloat(amountInRupees);

  if (isNaN(inr) || inr < 10) {
    throw new ApiError(400, 'Minimum top-up amount is ₹10');
  }

  try {
    assertQfixConfigured();
  } catch (err) {
    throw new ApiError(500, err.message);
  }

  const coinsToCredit = Math.floor(inr * config.coinsPerInr);
  const amountInPaise = Math.round(inr * 100);
  const reference = generateReference('DGTOPUP');
  const callbackUrl = getQfixCallbackUrl(req);
  const frontendOrigin = getClientBaseUrl(req);

  const order = await PaymentOrder.create({
    userId: req.user._id,
    razorpayOrderId: reference,
    qfixReference: reference,
    gateway: 'qfix',
    amountInRupees: inr,
    coins: coinsToCredit,
    bonusCoins: 0,
    totalCoins: coinsToCredit,
    commissionBaseCoins: coinsToCredit,
    referredBy: req.user.referredBy || null,
    status: 'created',
    creditStatus: 'pending',
    commissionStatus: 'none',
    ipAddress: req.ip || '',
    userAgent: req.headers['user-agent'] || '',
    metadata: {
      createdAtClient: new Date().toISOString(),
      gateway: 'qfix',
      callbackUrl,
      frontendOrigin
    }
  });

  const payload = buildInitiatePayload({
    reference,
    amount: inr,
    currency: 'INR',
    customerName: req.user.name,
    customerEmail: req.user.email,
    customerNumber: req.user.phone,
    customerAddress: 'India',
    customerCity: 'Mumbai',
    customerState: 'Maharashtra',
    customerCountry: 'IND',
    customerPincode: '400001',
    returnUrl: callbackUrl,
    udf: {
      udf_1: req.user._id.toString(),
      udf_2: 'wallet_topup',
      udf_3: reference
    }
  });

  let paymentUrl = '';
  try {
    paymentUrl = buildPaymentUrl(payload);
  } catch (err) {
    order.status = 'failed';
    order.creditStatus = 'failed';
    await order.save();
    throw new ApiError(500, `QFix order creation failed: ${err.message}`);
  }

  res.status(201).json(
    new ApiResponse(
      201,
      {
        gateway: 'qfix',
        orderId: reference,
        reference,
        paymentUrl,
        amount: amountInPaise,
        amountInRupees: inr,
        coins: coinsToCredit,
        currency: 'INR',
        user: {
          name: req.user.name,
          phone: req.user.phone,
          email: req.user.email
        }
      },
      'Payment order created'
    )
  );
});

// @desc    Verify QFix payment and credit coins (idempotent)
// @route   POST /api/v1/wallet/verify-payment
const verifyPayment = asyncHandler(async (req, res) => {
  const reference =
    req.body.reference ||
    req.body.qfixReference ||
    req.body.orderId ||
    req.body.razorpayOrderId;

  if (!reference) {
    throw new ApiError(400, 'Payment reference is required');
  }

  const paymentOrder = await findOrderByReference(reference);
  if (!paymentOrder) {
    throw new ApiError(404, 'Payment order not found');
  }

  if (String(paymentOrder.userId) !== String(req.user._id)) {
    throw new ApiError(403, 'This payment order does not belong to your account');
  }

  if (paymentOrder.status === 'paid') {
    const result = await creditPaidOrder(paymentOrder);
    const commission = await getCommissionSummary(req.user._id);
    return res.status(200).json(
      new ApiResponse(
        200,
        {
          walletBalance: result.user.walletBalance,
          coinsAdded: paymentOrder.coins,
          alreadyCredited: true,
          commission
        },
        'Coins already credited for this order'
      )
    );
  }

  if (['failed', 'refunded'].includes(paymentOrder.status)) {
    throw new ApiError(400, `This payment order is ${paymentOrder.status} and cannot be credited`);
  }

  let status = null;
  try {
    status = await fetchTransactionStatus(reference);
  } catch (err) {
    console.warn('[QFix] verify notice:', err.message);
  }

  if (!status) {
    // The hosted-checkout callback may have already credited this order.
    const refreshed = await PaymentOrder.findById(paymentOrder._id);
    if (refreshed && refreshed.status === 'paid') {
      const result = await creditPaidOrder(refreshed);
      const commission = await getCommissionSummary(req.user._id);
      return res.status(200).json(
        new ApiResponse(
          200,
          {
            walletBalance: result.user.walletBalance,
            coinsAdded: refreshed.coins,
            alreadyCredited: true,
            commission
          },
          'Coins already credited for this order'
        )
      );
    }
    throw new ApiError(400, 'Unable to verify payment status from QFix right now. Please try again shortly.');
  }

  const isSuccess = String(status.status || status.result || '').toLowerCase() === 'success';
  if (!isSuccess) {
    const message =
      status.errorDescription || status.errorDesc || status.status || 'Payment not successful';
    throw new ApiError(400, `Payment verification failed: ${message}`);
  }

  const result = await creditPaidOrder(paymentOrder, {
    paymentId: status.qfixReferenceNumber || status.paymentId || '',
    paymentMode: status.paymentMode || ''
  });
  const commission = await getCommissionSummary(paymentOrder.userId);

  res.status(200).json(
    new ApiResponse(
      200,
      {
        walletBalance: result.user.walletBalance,
        coinsAdded: paymentOrder.coins,
        transaction: result.transaction,
        idempotent: result.idempotent,
        order: result.order,
        commissions: result.commissions,
        commission
      },
      `Payment successful! ${paymentOrder.coins} coins added to your wallet.`
    )
  );
});

// @desc    QFix hosted checkout callback / return URL
// @route   GET|POST /api/v1/wallet/qfix/callback
const qfixCallback = asyncHandler(async (req, res) => {
  // Gateway-initiated redirect: Origin/Referer belongs to QFix, so rely on the
  // frontend origin stored at order creation; fall back to config/backend.
  const fallbackClientUrl = (
    config.clientUrl ||
    getBackendBaseUrl(req) ||
    'http://localhost:5173'
  ).replace(/\/+$/, '');

  try {
    const source = { ...(req.query || {}), ...(req.body || {}) };
    const encrypted = source.payload || source.encPayload;

    if (!encrypted) {
      return res.redirect(`${fallbackClientUrl}/wallet?payment=failed&reason=missing_payload`);
    }

    let data;
    try {
      data = parsePipe(decryptPayload(encrypted));
    } catch (err) {
      console.error('[QFix] callback decrypt error:', err.message);
      return res.redirect(`${fallbackClientUrl}/wallet?payment=failed&reason=invalid_payload`);
    }

    const reference =
      data.trackId ||
      data.merchantReferenceNumber ||
      data.merchant_unique_reference_number ||
      data.udf_3;

    if (!reference) {
      return res.redirect(`${fallbackClientUrl}/wallet?payment=failed&reason=missing_reference`);
    }

    const order = await findOrderByReference(reference);
    if (!order) {
      return res.redirect(`${fallbackClientUrl}/wallet?payment=failed&reason=order_not_found`);
    }

    const clientUrl = (
      isUsableUrl(order?.metadata?.frontendOrigin) ||
      fallbackClientUrl
    ).replace(/\/+$/, '');

    const isSuccess = String(data.result || data.status || '').toUpperCase() === 'SUCCESS';

    if (!isSuccess) {
      if (order.status !== 'paid' && order.status !== 'refunded') {
        order.status = 'failed';
        order.creditStatus = 'failed';
        order.metadata = {
          ...(order.metadata || {}),
          qfixFailureReason: data.errorDescription || data.errorCode || 'Payment failed',
          qfixRaw: data
        };
        await order.save();
      }
      const reason = encodeURIComponent(data.errorDescription || data.errorCode || 'Payment unsuccessful');
      return res.redirect(`${clientUrl}/wallet?payment=failed&reason=${reason}`);
    }

    await creditPaidOrder(order, {
      paymentId: data.paymentId || data.qfixReferenceNumber || '',
      paymentMode: data.paymentMode || ''
    });

    return res.redirect(
      `${clientUrl}/wallet?payment=success&reference=${encodeURIComponent(reference)}`
    );
  } catch (error) {
    console.error('[QFix] callback error:', error);
    return res.redirect(`${fallbackClientUrl}/wallet?payment=failed&reason=server_error`);
  }
});

// @desc    User requests wallet withdrawal (UPI or Bank)
// @route   POST /api/v1/wallet/withdraw
const requestWithdrawal = asyncHandler(async (req, res) => {
  const { amount, payoutMethod } = req.body;
  const coins = round2(parseFloat(amount));

  if (!Number.isFinite(coins) || coins <= 0) {
    throw new ApiError(400, 'Valid withdrawal amount is required');
  }

  const policy = await getPolicy();
  const minWithdrawal = policy.wallet.minWithdrawalCoins;
  const maxWithdrawal = policy.wallet.maxWithdrawalCoins;

  if (coins < minWithdrawal) {
    throw new ApiError(400, `Minimum withdrawal amount is ${minWithdrawal} coins`);
  }

  if (coins > maxWithdrawal) {
    throw new ApiError(
      400,
      `Maximum withdrawal limit is ${maxWithdrawal} coins per request. Please reduce the amount.`
    );
  }

  if (![PAYOUT_METHODS.UPI, PAYOUT_METHODS.BANK].includes(payoutMethod)) {
    throw new ApiError(400, 'Invalid payout method. Must be "upi" or "bank"');
  }

  const user = await User.findById(req.user._id);
  if (round2(user.walletBalance) < coins) {
    throw new ApiError(
      400,
      `Insufficient wallet balance. Requested: ${coins} coins, Available: ${user.walletBalance} coins`
    );
  }

  // Enforce 1x wagering requirement on recharges and referral commissions
  const wagering = await walletService.getWageringStatus(user._id, user.walletBalance);
  if (coins > wagering.withdrawableBalance) {
    throw new ApiError(
      400,
      `Play at least ${wagering.unwageredCoins} more coins in games before withdrawing deposits/referral bonuses. Withdrawable now: ${wagering.withdrawableBalance} coins.`
    );
  }

  // Check that payout details are filled
  const details = user.payoutDetails || {};
  if (payoutMethod === PAYOUT_METHODS.UPI && !details.upiId) {
    throw new ApiError(400, 'Please set up your UPI ID in Profile/Payout settings first');
  }
  if (payoutMethod === PAYOUT_METHODS.BANK && (!details.accountNumber || !details.ifscCode)) {
    throw new ApiError(400, 'Please set up your Bank Account Number & IFSC code in Profile settings first');
  }

  // Create the request first, then reserve the coins atomically with an idempotency key.
  const withdrawal = await Withdrawal.create({
    userId: user._id,
    amount: coins,
    payoutMethod,
    payoutDetails: {
      upiId: details.upiId || '',
      accountHolderName: details.accountHolderName || '',
      accountNumber: details.accountNumber || '',
      ifscCode: details.ifscCode || '',
      bankName: details.bankName || ''
    },
    status: WITHDRAWAL_STATUS.PENDING,
    requestIp: req.ip || '',
    userAgent: req.headers['user-agent'] || ''
  });

  try {
    const { user: updatedUser } = await walletService.debitUser({
      userId: user._id,
      amount: coins,
      type: TRANSACTION_TYPES.WITHDRAWAL_REQUEST,
      source: 'withdrawal',
      description: `Withdrawal Request: ${coins} Coins via ${payoutMethod.toUpperCase()}`,
      referenceId: withdrawal._id,
      referenceType: 'Withdrawal',
      idempotencyKey: `withdrawal:${withdrawal._id}:debit`,
      metadata: {
        payoutMethod,
        withdrawalId: withdrawal._id
      }
    });

    res.status(201).json(
      new ApiResponse(
        201,
        {
          withdrawal,
          walletBalance: updatedUser.walletBalance
        },
        'Withdrawal request submitted successfully! Admin will review and transfer coins.'
      )
    );
  } catch (err) {
    withdrawal.status = WITHDRAWAL_STATUS.REJECTED;
    withdrawal.failureReason = err.message;
    withdrawal.processedAt = new Date();
    await withdrawal.save();
    throw err;
  }
});

// @desc    Get user's withdrawal requests
// @route   GET /api/v1/wallet/withdrawals
const getMyWithdrawals = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page || '1', 10));
  const limit = Math.max(1, Math.min(100, parseInt(req.query.limit || '20', 10)));
  const skip = (page - 1) * limit;

  const [total, withdrawals] = await Promise.all([
    Withdrawal.countDocuments({ userId: req.user._id }),
    Withdrawal.find({ userId: req.user._id })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
  ]);

  res.status(200).json(
    new ApiResponse(
      200,
      {
        withdrawals,
        pagination: {
          total,
          page,
          pages: Math.ceil(total / limit) || 1
        }
      },
      'Withdrawal history retrieved'
    )
  );
});

// @desc    Get manual UPI / QR payment configuration set by admin
// @route   GET /api/v1/wallet/manual-payment-info
const getManualPaymentInfo = asyncHandler(async (req, res) => {
  const setting = await Setting.findOne({ key: 'manual_payment_config' }).lean();
  const manual = setting?.manualPayment || {};

  res.status(200).json(
    new ApiResponse(
      200,
      {
        upiId: manual.upiId || '',
        upiName: manual.upiName || '',
        qrCodeImage: manual.qrCodeImage || '',
        instructions:
          manual.instructions ||
          'Scan QR or pay to the UPI ID, then upload your payment screenshot.'
      },
      'Manual payment info retrieved'
    )
  );
});

// @desc    Submit a manual UPI/QR recharge request with payment screenshot
// @route   POST /api/v1/wallet/manual-recharge
const submitManualRecharge = asyncHandler(async (req, res) => {
  const { amountInRupees, screenshot, utrNumber = '' } = req.body;
  const inr = parseFloat(amountInRupees);

  if (!Number.isFinite(inr) || inr < 10) {
    throw new ApiError(400, 'Minimum recharge amount is ₹10');
  }

  const uploadedFile = Array.isArray(req.files)
    ? req.files.find((file) => file.fieldname === 'screenshot')
    : null;

  let screenshotUrl = uploadedFile ? fileToBase64DataUrl(uploadedFile) || '' : '';

  if (!screenshotUrl) {
    const trimmedShot = typeof screenshot === 'string' ? screenshot.trim() : '';
    screenshotUrl = normalizeBase64Image(trimmedShot) || '';
  }

  if (!screenshotUrl) {
    throw new ApiError(400, 'Please upload a valid payment screenshot image');
  }

  if (screenshotUrl.length > 6500000) {
    throw new ApiError(400, 'Screenshot image is too large. Please upload a smaller image.');
  }

  const coinsToCredit = Math.floor(inr * config.coinsPerInr);
  const reference = generateReference('MANUPI');
  const cleanUtr = typeof utrNumber === 'string' ? utrNumber.trim().slice(0, 60) : '';

  const order = await PaymentOrder.create({
    userId: req.user._id,
    razorpayOrderId: reference,
    qfixReference: reference,
    gateway: 'manual_upi',
    amountInRupees: round2(inr),
    coins: coinsToCredit,
    bonusCoins: 0,
    totalCoins: coinsToCredit,
    commissionBaseCoins: coinsToCredit,
    referredBy: req.user.referredBy || null,
    status: 'pending_approval',
    creditStatus: 'pending',
    commissionStatus: 'none',
    screenshotUrl,
    utrNumber: cleanUtr,
    ipAddress: req.ip || '',
    userAgent: req.headers['user-agent'] || '',
    metadata: {
      createdAtClient: new Date().toISOString(),
      gateway: 'manual_upi'
    }
  });

  emitAdminAlert({
    type: 'manual_recharge_submitted',
    orderId: order._id,
    reference,
    userId: req.user._id,
    userName: req.user.name,
    amountInRupees: order.amountInRupees,
    coins: order.coins
  });

  res.status(201).json(
    new ApiResponse(
      201,
      {
        order: {
          _id: order._id,
          reference,
          amountInRupees: order.amountInRupees,
          coins: order.coins,
          status: order.status,
          utrNumber: order.utrNumber,
          screenshotUrl: order.screenshotUrl,
          createdAt: order.createdAt
        }
      },
      'Recharge screenshot submitted! Admin will verify and credit your wallet shortly.'
    )
  );
});

// @desc    Get logged-in user's manual recharge requests
// @route   GET /api/v1/wallet/manual-recharges
const getMyManualRecharges = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page || '1', 10));
  const limit = Math.max(1, Math.min(50, parseInt(req.query.limit || '20', 10)));
  const skip = (page - 1) * limit;

  const query = { userId: req.user._id, gateway: 'manual_upi' };
  const [total, recharges] = await Promise.all([
    PaymentOrder.countDocuments(query),
    PaymentOrder.find(query)
      .select('razorpayOrderId qfixReference amountInRupees coins status creditStatus utrNumber adminNote screenshotUrl createdAt paidAt reviewedAt')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean()
  ]);

  res.status(200).json(
    new ApiResponse(
      200,
      {
        recharges,
        pagination: {
          total,
          page,
          pages: Math.ceil(total / limit) || 1
        }
      },
      'Manual recharges retrieved'
    )
  );
});

module.exports = {
  getWallet,
  getTransactions,
  createPaymentOrder,
  verifyPayment,
  qfixCallback,
  getManualPaymentInfo,
  submitManualRecharge,
  getMyManualRecharges,
  requestWithdrawal,
  getMyWithdrawals
};
