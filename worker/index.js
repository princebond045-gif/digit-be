import { DurableObject } from 'cloudflare:workers';

const CONTAINER_PORT = 8080;
const DEFAULT_INACTIVITY_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
const MAX_READINESS_ATTEMPTS = 120;
const READINESS_RETRY_MS = 250;

const FORWARDED_ENV_KEYS = [
  'NODE_ENV',
  'MONGO_URI',
  'MONGODB_URI',
  'JWT_SECRET',
  'JWT_EXPIRES_IN',
  'CLIENT_URL',
  'BACKEND_URL',
  'SLOT_DURATION_MINUTES',
  'DEFAULT_SINGLE_MULTIPLIER',
  'DEFAULT_DOUBLE_MULTIPLIER',
  'QFIX_BASE_URL',
  'QFIX_MERCHANT_ID',
  'QFIX_SCHEME_CODE',
  'QFIX_RETURN_URL_CODE',
  'QFIX_PRIVATE_KEY',
  'QFIX_SALT',
  'QFIX_CALLBACK_URL',
  'COINS_PER_INR',
  'MIN_WITHDRAWAL_COINS',
  'KEEP_ALIVE_ENABLED',
  'KEEP_ALIVE_INTERVAL_MINUTES',
  'KEEP_ALIVE_URL'
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const resolveInactivityTimeoutMs = (env) => {
  const parsed = Number(env?.CONTAINER_INACTIVITY_TIMEOUT_MS);
  if (Number.isFinite(parsed) && parsed >= 10000) {
    // Cloudflare Containers caps inactivity timeout at 6 hours.
    return Math.min(parsed, 6 * 60 * 60 * 1000);
  }
  return DEFAULT_INACTIVITY_TIMEOUT_MS;
};

const buildContainerEnv = (env) => {
  const containerEnv = {
    NODE_ENV: env.NODE_ENV || 'production',
    PORT: String(CONTAINER_PORT),
    KEEP_ALIVE_ENABLED: env.KEEP_ALIVE_ENABLED || 'false'
  };

  for (const key of FORWARDED_ENV_KEYS) {
    if (env[key] !== undefined && env[key] !== null && String(env[key]) !== '') {
      containerEnv[key] = String(env[key]);
    }
  }

  return containerEnv;
};

export class BackendContainer extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.starting = null;
    this.monitoring = false;

    const container = ctx.container;
    if (container?.running) {
      void ctx.blockConcurrencyWhile(() =>
        container.setInactivityTimeout(resolveInactivityTimeoutMs(env))
      );
    }
  }

  async ensureContainerReady() {
    const container = this.ctx.container;
    if (!container) {
      throw new Error('Container binding is not configured on BackendContainer.');
    }

    const mongoUri = this.env.MONGO_URI || this.env.MONGODB_URI;
    if (!mongoUri || !this.env.JWT_SECRET) {
      throw new Error(
        'Missing required secrets (MONGO_URI and/or JWT_SECRET). Add them in Cloudflare Dashboard -> Worker -> Settings -> Variables and Secrets (or via `npx wrangler secret put`).'
      );
    }

    const timeoutMs = resolveInactivityTimeoutMs(this.env);

    if (!container.running) {
      const startOptions = {
        enableInternet: true,
        instance: this.env.CONTAINER_INSTANCE_TYPE || 'basic',
        env: buildContainerEnv(this.env)
      };

      if (container.images?.base) {
        startOptions.image = container.images.base;
      }

      container.start(startOptions);
    }

    if (!this.monitoring) {
      this.monitoring = true;
      void container
        .monitor()
        .catch((err) => {
          console.error('[BackendContainer] Container exited with error:', err);
        })
        .finally(() => {
          this.monitoring = false;
        });
    }

    await container.setInactivityTimeout(timeoutMs);

    const port = container.getTcpPort(CONTAINER_PORT);
    for (let attempt = 0; attempt < MAX_READINESS_ATTEMPTS; attempt++) {
      try {
        const res = await port.fetch('http://container/api/v1/health', {
          signal: AbortSignal.timeout(1000)
        });
        await res.body?.cancel();
        if (res.ok) {
          return;
        }
      } catch {
        // Express / MongoDB may still be booting inside the container.
      }
      await sleep(READINESS_RETRY_MS);
    }

    throw new Error('Backend container failed to pass /api/v1/health readiness check in time.');
  }

  async fetch(request) {
    this.starting ??= this.ensureContainerReady().finally(() => {
      this.starting = null;
    });
    await this.starting;

    const url = new URL(request.url);
    const originalHost = request.headers.get('host') || url.host;
    const originalProto = url.protocol.replace(':', '');

    url.protocol = 'http:';
    url.host = 'container';

    const forwarded = new Request(url, request);
    forwarded.headers.delete('host');
    if (!forwarded.headers.has('x-forwarded-host') && originalHost) {
      forwarded.headers.set('x-forwarded-host', originalHost);
    }
    if (!forwarded.headers.has('x-forwarded-proto') && originalProto) {
      forwarded.headers.set('x-forwarded-proto', originalProto);
    }

    return this.ctx.container.getTcpPort(CONTAINER_PORT).fetch(forwarded);
  }
}

const getSingletonBackend = (env) => {
  const id = env.BACKEND_CONTAINER.idFromName('digit-be-singleton');
  return env.BACKEND_CONTAINER.get(id);
};

export default {
  async fetch(request, env) {
    const stub = getSingletonBackend(env);
    return stub.fetch(request);
  },

  async scheduled(_event, env, ctx) {
    const stub = getSingletonBackend(env);
    ctx.waitUntil(
      stub
        .fetch('https://container/api/v1/health')
        .then((res) => res.body?.cancel())
        .catch((err) => console.error('[BackendWorker] Keep-warm ping failed:', err))
    );
  }
};
