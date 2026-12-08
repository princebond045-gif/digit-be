const isUsableUrl = (value) => {
  const raw = String(value || '').trim();
  if (!raw || raw === '*' || !/^https?:\/\//i.test(raw)) return '';
  return raw.replace(/\/+$/, '');
};

const firstHeaderValue = (value) => {
  if (Array.isArray(value)) return String(value[0] || '').trim();
  return String(value || '').split(',')[0].trim();
};

// Public base URL of the backend (used for server-to-server callbacks).
const getBackendBaseUrl = (req) => {
  const configured = isUsableUrl(process.env.BACKEND_URL);
  if (configured) return configured;

  const proto = firstHeaderValue(req?.headers?.['x-forwarded-proto']) || req?.protocol || 'http';
  const host = firstHeaderValue(req?.headers?.['x-forwarded-host']) || req?.headers?.host;
  if (!host) return '';
  return `${proto}://${host}`.replace(/\/+$/, '');
};

// Public base URL of the frontend (used for referral links / browser redirects).
const getClientBaseUrl = (req) => {
  const configured = isUsableUrl(process.env.CLIENT_URL);
  if (configured) return configured;

  const origin = isUsableUrl(req?.headers?.origin);
  if (origin) return origin;

  const referer = req?.headers?.referer;
  if (referer) {
    try {
      const url = new URL(referer);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        return `${url.protocol}//${url.host}`.replace(/\/+$/, '');
      }
    } catch {
      // ignore malformed referer
    }
  }

  return '';
};

module.exports = {
  isUsableUrl,
  getBackendBaseUrl,
  getClientBaseUrl
};
