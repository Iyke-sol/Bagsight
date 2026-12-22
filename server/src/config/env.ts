import { z } from 'zod';

/**
 * Secure configuration module.
 *
 * - Every secret is read ONLY here, on the server.
 * - Secrets are never logged; `describeConfig()` returns a redacted view.
 * - Missing optional integrations (database) put the app into an
 *   explicit "not configured" state instead of silently faking behaviour.
 */

const optionalString = z
  .string()
  .trim()
  .transform((v) => (v.length === 0 ? undefined : v))
  .optional();

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  HOST: z.string().default('127.0.0.1'),

  /** Comma-separated list of browser origins allowed to call the API. */
  CORS_ORIGINS: z.string().default('http://localhost:5173,http://127.0.0.1:5173'),

  /** Secret used to sign the anonymous workspace cookie. >= 32 chars. */
  SESSION_SECRET: optionalString,

  // ---- CoinGecko ---------------------------------------------------------
  COINGECKO_API_KEY: optionalString,
  /** Fixed — never derived from user input (SSRF protection). */
  COINGECKO_BASE_URL: z
    .string()
    .url()
    .default('https://pro-api.coingecko.com/api/v3')
    .refine((u) => /^https:\/\/(pro-api|api)\.coingecko\.com\/api\/v3\/?$/.test(u), {
      message: 'COINGECKO_BASE_URL must be an official coingecko.com API host',
    }),
  /** Max outbound CoinGecko calls per minute enforced locally (Analyst plan = 500/min). */
  COINGECKO_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(10).max(1000).default(400),
  COINGECKO_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(15000),
  COINGECKO_WS_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  // ---- Solana (our own RPC / explorer / any future tx code) ------------------
  /**
   * Hackathon rule: devnet by default. Mainnet only on explicit opt-in.
   * Note: CoinGecko's onchain index (network id `solana`) is mainnet; this setting
   * governs our own Solana RPC usage, not CoinGecko reads.
   */
  SOLANA_CLUSTER: z.enum(['devnet', 'testnet', 'mainnet-beta', 'localnet']).default('devnet'),
  /** Optional override; defaults to the public endpoint for SOLANA_CLUSTER. Must be http(s). */
  SOLANA_RPC_URL: optionalString.refine((u) => u === undefined || /^https?:\/\//.test(u), {
    message: 'SOLANA_RPC_URL must start with http:// or https://',
  }),

  // ---- Database ------------------------------------------------------------
  DATABASE_URL: optionalString,

  // ---- Background jobs -----------------------------------------------------
  JOBS_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  /** Cron expressions are evaluated in BRIEF_TIMEZONE. */
  BRIEF_TIMEZONE: z.string().default('UTC'),
  MORNING_BRIEF_CRON: z.string().default('0 7 * * *'),
  EVENING_BRIEF_CRON: z.string().default('0 19 * * *'),
  ALERT_CHECK_CRON: z.string().default('*/10 * * * *'),
  /**
   * Shared secret for /api/cron/* (Vercel Cron sends it as `Authorization: Bearer ...`).
   * Those routes answer 401 to everyone while it is unset.
   */
  CRON_SECRET: optionalString.refine((v) => v === undefined || v.length >= 16, {
    message: 'CRON_SECRET must be at least 16 characters',
  }),
  /** Set to "1" by Vercel itself: no long-running process, so no in-process cron or SSE. */
  VERCEL: optionalString,
  /** Upper bound of personalised briefs generated per scheduled run (API credit guard). */
  MAX_SCHEDULED_WORKSPACE_BRIEFS: z.coerce.number().int().min(0).max(500).default(25),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Set to "true" when running behind a reverse proxy (needed for correct client IPs in rate limiting). */
  TRUST_PROXY: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

export type AppConfig = z.infer<typeof EnvSchema> & {
  coingeckoConfigured: boolean;
  databaseConfigured: boolean;
  serverless: boolean;
  solanaRpcUrl: string;
  corsOrigins: string[];
  sessionSecret: string;
};

const SOLANA_RPC_PRESETS: Record<'devnet' | 'testnet' | 'mainnet-beta' | 'localnet', string> = {
  devnet: 'https://api.devnet.solana.com',
  testnet: 'https://api.testnet.solana.com',
  'mainnet-beta': 'https://api.mainnet-beta.solana.com',
  localnet: 'http://127.0.0.1:8899',
};

function load(): AppConfig {
  // Normalize blank `KEY=` lines from `.env` files to `undefined` so defaults & optional enums apply cleanly.
  const sanitizedEnv: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) {
    sanitizedEnv[k] = typeof v === 'string' && v.trim() === '' ? undefined : v?.trim();
  }

  const parsed = EnvSchema.safeParse(sanitizedEnv);
  if (!parsed.success) {
    // Print only variable names + messages — never values.
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const env = parsed.data;

  let sessionSecret = env.SESSION_SECRET;
  if (!sessionSecret || sessionSecret.length < 32) {
    if (env.NODE_ENV === 'production') {
      throw new Error('SESSION_SECRET must be set to a random string of at least 32 characters in production.');
    }
    // Development only: ephemeral secret (workspace cookies reset on restart).
    sessionSecret = cryptoRandom();
  }

  return {
    ...env,
    coingeckoConfigured: Boolean(env.COINGECKO_API_KEY),
    databaseConfigured: Boolean(env.DATABASE_URL),
    serverless: Boolean(env.VERCEL),
    // Vercel always sits in front of the function, so client IPs come from its proxy header.
    TRUST_PROXY: env.TRUST_PROXY || Boolean(env.VERCEL),
    solanaRpcUrl: env.SOLANA_RPC_URL ?? SOLANA_RPC_PRESETS[env.SOLANA_CLUSTER],
    corsOrigins: env.CORS_ORIGINS.split(',')
      .map((o) => o.trim())
      .filter(Boolean),
    sessionSecret,
  };
}

function cryptoRandom(): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString('hex');
}

export const config: AppConfig = load();

/** Redacted, browser-safe description of which integrations are configured. */
export function describeConfig() {
  return {
    environment: config.NODE_ENV,
    coingecko: { configured: config.coingeckoConfigured, plan: 'pro-api (x-cg-pro-api-key)' },
    database: { configured: config.databaseConfigured },
    jobs: { enabled: config.JOBS_ENABLED, timezone: config.BRIEF_TIMEZONE },
    // RPC URL is not exposed: a custom one may embed a provider key.
    solana: { cluster: config.SOLANA_CLUSTER, customRpc: Boolean(config.SOLANA_RPC_URL) },
  };
}
