const http = require('http');
const https = require('https');
const config = require('../config/config');
const { isUsableUrl } = require('../utils/urlHelper');

const DEFAULT_INTERVAL_MINUTES = 14;
const REQUEST_TIMEOUT_MS = 10000;

let keepAliveTimer = null;

/**
 * Resolve the health-check URL to ping every 14 minutes.
 * Prefers KEEP_ALIVE_URL, then Render's RENDER_EXTERNAL_URL, then BACKEND_URL,
 * and falls back to the local server port when no external URL is configured.
 */
const resolveHealthUrl = () => {
  const explicitUrl = isUsableUrl(process.env.KEEP_ALIVE_URL);
  if (explicitUrl) {
    return explicitUrl.endsWith('/health') ? explicitUrl : `${explicitUrl}/api/v1/health`;
  }

  const externalBase =
    isUsableUrl(process.env.RENDER_EXTERNAL_URL) || isUsableUrl(config.backendUrl);
  if (externalBase) {
    return `${externalBase}/api/v1/health`;
  }

  return `http://127.0.0.1:${config.port}/api/v1/health`;
};

/**
 * Perform a single non-blocking GET request to the health endpoint.
 */
const pingHealthEndpoint = (targetUrl) => {
  return new Promise((resolve) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(targetUrl);
    } catch (error) {
      console.warn(`[KeepAlive] Invalid health URL "${targetUrl}": ${error.message}`);
      return resolve({ ok: false, error: error.message });
    }

    const client = parsedUrl.protocol === 'https:' ? https : http;
    const req = client.get(
      parsedUrl,
      {
        timeout: REQUEST_TIMEOUT_MS,
        headers: {
          'User-Agent': 'DigiGames-KeepAlive/1.0'
        }
      },
      (res) => {
        // Drain response body so the socket is released immediately.
        res.resume();
        if (res.statusCode >= 200 && res.statusCode < 400) {
          console.log(`[KeepAlive] Health ping OK (${res.statusCode}) -> ${targetUrl}`);
          resolve({ ok: true, statusCode: res.statusCode });
        } else {
          console.warn(`[KeepAlive] Health ping returned ${res.statusCode} -> ${targetUrl}`);
          resolve({ ok: false, statusCode: res.statusCode });
        }
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Request timed out'));
    });

    req.on('error', (error) => {
      console.warn(`[KeepAlive] Health ping failed -> ${targetUrl}: ${error.message}`);
      resolve({ ok: false, error: error.message });
    });
  });
};

/**
 * Start the 14-minute keep-alive interval for Render deployments.
 */
const startKeepAliveCron = () => {
  if (keepAliveTimer) return keepAliveTimer;

  if (String(process.env.KEEP_ALIVE_ENABLED || '').toLowerCase() === 'false') {
    console.log('[KeepAlive] Disabled via KEEP_ALIVE_ENABLED=false');
    return null;
  }

  const parsedMinutes = parseFloat(process.env.KEEP_ALIVE_INTERVAL_MINUTES || '');
  const intervalMinutes =
    Number.isFinite(parsedMinutes) && parsedMinutes > 0
      ? parsedMinutes
      : DEFAULT_INTERVAL_MINUTES;
  const intervalMs = Math.round(intervalMinutes * 60 * 1000);
  const targetUrl = resolveHealthUrl();

  keepAliveTimer = setInterval(() => {
    pingHealthEndpoint(targetUrl);
  }, intervalMs);

  // Do not prevent graceful Node process shutdown.
  if (typeof keepAliveTimer.unref === 'function') {
    keepAliveTimer.unref();
  }

  console.log(`[KeepAlive] Cron active: pinging ${targetUrl} every ${intervalMinutes} min`);
  return keepAliveTimer;
};

/**
 * Stop the keep-alive interval during shutdown.
 */
const stopKeepAliveCron = () => {
  if (keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }
};

module.exports = {
  DEFAULT_INTERVAL_MINUTES,
  resolveHealthUrl,
  pingHealthEndpoint,
  startKeepAliveCron,
  stopKeepAliveCron
};
