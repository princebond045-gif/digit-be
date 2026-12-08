const crypto = require('crypto');

const { isUsableUrl } = require('../utils/urlHelper');

/**
 * QFix Payment Gateway helpers
 *
 * Payload is encrypted with AES-256-CBC:
 *   key = SHA-256(privateKey)
 *   iv  = salt (strictly 16 bytes UTF-8)
 * and encoded as URL-safe Base64 without padding (base64url).
 */

const DEFAULTS = {
  baseUrl: 'https://www.eduqfix.com'
};

const qfixConfig = () => ({
  merchantId: process.env.QFIX_MERCHANT_ID,
  schemeCode: process.env.QFIX_SCHEME_CODE,
  returnUrlCode: process.env.QFIX_RETURN_URL_CODE || '',
  privateKey: process.env.QFIX_PRIVATE_KEY,
  salt: process.env.QFIX_SALT,
  baseUrl: (process.env.QFIX_BASE_URL || DEFAULTS.baseUrl).replace(/\/+$/, ''),
  clientUrl: isUsableUrl(process.env.CLIENT_URL),
  callbackUrl: process.env.QFIX_CALLBACK_URL || '',
  backendUrl: isUsableUrl(process.env.BACKEND_URL)
});

const missingConfigKeys = () => {
  const config = qfixConfig();
  // returnUrlCode is optional; we intentionally leave it empty and rely on return_url.
  const required = {
    QFIX_MERCHANT_ID: config.merchantId,
    QFIX_SCHEME_CODE: config.schemeCode,
    QFIX_PRIVATE_KEY: config.privateKey,
    QFIX_SALT: config.salt
  };
  return Object.entries(required)
    .filter(([, value]) => !value)
    .map(([key]) => key);
};

const isQfixConfigured = () => missingConfigKeys().length === 0;

const assertQfixConfigured = () => {
  const missing = missingConfigKeys();
  if (missing.length > 0) {
    throw new Error(`QFix is not configured. Missing: ${missing.join(', ')}`);
  }
  const { salt } = qfixConfig();
  if (Buffer.byteLength(salt, 'utf8') !== 16) {
    throw new Error('QFIX_SALT must be exactly 16 characters (AES IV length)');
  }
};

const sha256 = (value) => crypto.createHash('sha256').update(value, 'utf8').digest();

const encryptPayload = (plainText) => {
  assertQfixConfigured();
  const { privateKey, salt } = qfixConfig();
  const cipher = crypto.createCipheriv('aes-256-cbc', sha256(privateKey), Buffer.from(salt, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
  return encrypted.toString('base64url');
};

const decryptPayload = (encryptedText) => {
  assertQfixConfigured();
  const { privateKey, salt } = qfixConfig();
  const decipher = crypto.createDecipheriv('aes-256-cbc', sha256(privateKey), Buffer.from(salt, 'utf8'));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(String(encryptedText), 'base64url')),
    decipher.final()
  ]);
  return plain.toString('utf8');
};

/** Parse QFix pipe-separated payloads: a=1|b=2|c= */
const parsePipe = (text) =>
  String(text || '')
    .split('|')
    .filter((part) => part.length > 0)
    .reduce((acc, part) => {
      const index = part.indexOf('=');
      if (index === -1) {
        acc[part.trim()] = '';
      } else {
        acc[part.slice(0, index).trim()] = part.slice(index + 1);
      }
      return acc;
    }, {});

const clean = (value, maxLength) =>
  String(value ?? '')
    .replace(/[|\r\n]/g, ' ')
    .trim()
    .slice(0, maxLength);

/**
 * Build the ordered payload expected by Qfix /checkout/integration/payment
 */
const buildInitiatePayload = ({
  reference,
  amount,
  currency = 'INR',
  customerName,
  customerEmail,
  customerNumber,
  customerAddress,
  customerCity,
  customerState,
  customerCountry = 'IND',
  customerPincode,
  returnUrl = '',
  udf = {}
}) => {
  const fields = {
    merchant_unique_reference_number: clean(reference, 45),
    amount: Number(amount).toFixed(2),
    currency_code: clean(currency, 3).toUpperCase(),
    customer_name: clean(customerName || 'Customer', 100),
    customer_email: clean(customerEmail || 'customer@example.com', 100),
    customer_number: clean(String(customerNumber || '9999999999').replace(/\D/g, '').slice(-10), 10),
    customer_address: clean(customerAddress || 'Address', 200),
    customer_city: clean(customerCity || 'City', 50),
    customer_state: clean(customerState || 'State', 50),
    customer_country: clean(customerCountry, 3).toUpperCase(),
    customer_pincode: clean(customerPincode || '111111', 10),
    return_url_code: '',
    udf_1: clean(udf.udf_1, 255),
    udf_2: clean(udf.udf_2, 255),
    udf_3: clean(udf.udf_3, 255),
    udf_4: clean(udf.udf_4, 255),
    udf_5: clean(udf.udf_5, 255),
    udf_6: clean(udf.udf_6, 255),
    udf_7: clean(udf.udf_7, 255),
    udf_8: clean(udf.udf_8, 255),
    udf_9: clean(udf.udf_9, 255),
    udf_10: clean(udf.udf_10, 255),
    date: new Date().toISOString().slice(0, 10),
    split_payment_data: '',
    return_url: clean(returnUrl, 255),
    product_details: ''
  };

  return Object.entries(fields)
    .map(([key, value]) => `${key}=${value}`)
    .join('|');
};

/**
 * Generate Qfix hosted checkout redirect URL
 */
const buildPaymentUrl = (payloadString) => {
  assertQfixConfigured();
  const { merchantId, schemeCode, baseUrl } = qfixConfig();
  const params = new URLSearchParams({
    merchantId,
    command: 'INITIATE',
    schemeCode,
    payload: encryptPayload(payloadString)
  });
  return `${baseUrl}/checkout/integration/payment?${params.toString()}`;
};

/**
 * Server-to-server status verification via /erp/integration/verify
 */
const fetchTransactionStatus = async (reference) => {
  assertQfixConfigured();
  const { merchantId, schemeCode, baseUrl } = qfixConfig();
  const encPayload = encryptPayload(`merchantReferenceNumber=${reference}`);
  const params = new URLSearchParams({
    merchantId,
    type: 'PIPE_SEPARATED',
    encPayload,
    schemeCode
  });

  const response = await fetch(`${baseUrl}/erp/integration/verify?${params.toString()}`, {
    method: 'GET',
    headers: { Accept: 'text/plain' }
  });
  const text = (await response.text()).trim();

  if (!response.ok) {
    throw new Error(`QFix verify failed with HTTP ${response.status}: ${text.slice(0, 200)}`);
  }

  let outer;
  if (text.startsWith('{')) {
    try {
      outer = JSON.parse(text);
    } catch {
      outer = null;
    }
  }
  if (!outer) {
    outer = {};
    for (const part of text.split(/[&|]/)) {
      const index = part.indexOf('=');
      if (index !== -1) {
        outer[part.slice(0, index).trim()] = part.slice(index + 1);
      }
    }
  }

  if (!outer.encPayload) {
    const message = outer.errorDesc || outer.status || text.slice(0, 200);
    throw new Error(`QFix verify: ${message}`);
  }
  return parsePipe(decryptPayload(outer.encPayload));
};

module.exports = {
  qfixConfig,
  isQfixConfigured,
  assertQfixConfigured,
  encryptPayload,
  decryptPayload,
  parsePipe,
  buildInitiatePayload,
  buildPaymentUrl,
  fetchTransactionStatus
};
