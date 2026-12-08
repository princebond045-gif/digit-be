const ROLES = {
  USER: 'user',
  ADMIN: 'admin'
};

const BET_TYPES = {
  SINGLE: 'single', // 0 - 9
  DOUBLE: 'double'  // 10 - 99
};

const SLOT_STATUS = {
  OPEN: 'open',         // Betting is allowed
  CLOSED: 'closed',     // Slot time ended, waiting for results
  DECLARED: 'declared'  // Both or relevant results declared
};

const BET_STATUS = {
  PENDING: 'pending',
  WON: 'won',
  LOST: 'lost',
  REFUNDED: 'refunded'
};

const CRASH_ROUND_STATUS = {
  BETTING: 'betting',   // Accepting bets before takeoff
  FLYING: 'flying',     // Plane is flying, multiplier rising
  CRASHED: 'crashed'    // Flew away / crashed
};

const CRASH_BET_STATUS = {
  ACTIVE: 'active',
  CASHED_OUT: 'cashed_out',
  LOST: 'lost'
};

const ROULETTE_ROUND_STATUS = {
  OPEN: 'open',             // Accepting bets (10s)
  CALCULATING: 'calculating', // Determining winning pocket with 60:40 risk engine (3s)
  SPINNING: 'spinning',     // Ball spinning around wheel (10s)
  WIN_REVEAL: 'win_reveal', // Winner announcement & payout (3s)
  COOLDOWN: 'cooldown',     // Intermission before next round (4s)
  COMPLETED: 'completed'
};

const ROULETTE_BET_STATUS = {
  PENDING: 'pending',
  WON: 'won',
  LOST: 'lost',
  REFUNDED: 'refunded'
};

const COLOR_ROUND_STATUS = {
  OPEN: 'open',             // Accepting bets (0-22s)
  CALCULATING: 'calculating', // Bet lock & 60:40 risk calculation (22-25s)
  WIN_REVEAL: 'win_reveal', // Winner announcement (25-28s)
  COOLDOWN: 'cooldown',     // Intermission before next round (28-30s)
  COMPLETED: 'completed'
};

const COLOR_BET_STATUS = {
  PENDING: 'pending',
  WON: 'won',
  LOST: 'lost',
  REFUNDED: 'refunded'
};

const COLOR_OPTIONS = ['red', 'green', 'blue', 'yellow', 'purple', 'orange'];

const COLOR_MULTIPLIERS = {
  red: 10,
  green: 6,
  blue: 5,
  yellow: 4,
  purple: 3,
  orange: 2
};

const COLOR_BET_TYPES = {
  COLOR: 'color'
};

const TRANSACTION_TYPES = {
  BET_PLACED: 'bet_placed',
  BET_WON: 'bet_won',
  CRASH_BET: 'crash_bet',
  CRASH_CASHOUT: 'crash_cashout',
  ROULETTE_BET: 'roulette_bet',
  ROULETTE_WON: 'roulette_won',
  COLOR_BET: 'color_bet',
  COLOR_WON: 'color_won',
  QFIX_TOPUP: 'qfix_topup',
  MANUAL_TOPUP: 'manual_topup',
  RAZORPAY_TOPUP: 'razorpay_topup',
  WITHDRAWAL_REQUEST: 'withdrawal_request',
  WITHDRAWAL_COMPLETED: 'withdrawal_completed',
  WITHDRAWAL_REFUND: 'withdrawal_refund',
  ADMIN_RECHARGE: 'admin_recharge',
  ADMIN_DEDUCT: 'admin_deduct',
  REFERRAL_COMMISSION: 'referral_commission',
  REFERRAL_COMMISSION_REVERSAL: 'referral_commission_reversal',
  REFUND: 'refund'
};

const REFERRAL_COMMISSION_STATUS = {
  PROCESSING: 'processing',
  CREDITED: 'credited',
  INELIGIBLE: 'ineligible',
  REVERSED: 'reversed',
  FAILED: 'failed'
};

const REFERRAL_LEVELS = [1, 2, 3];

const REFERRAL_SOURCES = {
  REGISTRATION: 'registration',
  PRE_DEPOSIT: 'pre_deposit',
  ADMIN: 'admin'
};

const WITHDRAWAL_STATUS = {
  PENDING: 'pending',
  COMPLETED: 'completed',
  REJECTED: 'rejected'
};

const PAYOUT_METHODS = {
  UPI: 'upi',
  BANK: 'bank'
};

module.exports = {
  ROLES,
  BET_TYPES,
  SLOT_STATUS,
  BET_STATUS,
  CRASH_ROUND_STATUS,
  CRASH_BET_STATUS,
  ROULETTE_ROUND_STATUS,
  ROULETTE_BET_STATUS,
  COLOR_ROUND_STATUS,
  COLOR_BET_STATUS,
  COLOR_BET_TYPES,
  COLOR_OPTIONS,
  COLOR_MULTIPLIERS,
  TRANSACTION_TYPES,
  REFERRAL_COMMISSION_STATUS,
  REFERRAL_LEVELS,
  REFERRAL_SOURCES,
  WITHDRAWAL_STATUS,
  PAYOUT_METHODS
};
