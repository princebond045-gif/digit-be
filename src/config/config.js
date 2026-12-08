require('dotenv').config();

const { isUsableUrl } = require('../utils/urlHelper');

module.exports = {
  port: process.env.PORT || 5000,
  nodeEnv: process.env.NODE_ENV || 'development',
  mongoUri: process.env.MONGODB_URI || process.env.MONGO_URI,
  jwtSecret: process.env.JWT_SECRET || 'fallback_secret_key_change_in_prod',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  // Optional overrides. When unset (or '*'), URLs are auto-detected from each request.
  clientUrl: isUsableUrl(process.env.CLIENT_URL),
  backendUrl: isUsableUrl(process.env.BACKEND_URL),
  slotDurationMinutes: parseInt(process.env.SLOT_DURATION_MINUTES || '10', 10),
  defaultSingleMultiplier: parseFloat(process.env.DEFAULT_SINGLE_MULTIPLIER || '2'),
  defaultDoubleMultiplier: parseFloat(process.env.DEFAULT_DOUBLE_MULTIPLIER || '2'),
  qfixCallbackUrl: process.env.QFIX_CALLBACK_URL || '',
  coinsPerInr: parseFloat(process.env.COINS_PER_INR || '1'),
  minWithdrawalCoins: parseInt(process.env.MIN_WITHDRAWAL_COINS || '100', 10)
};
