import { z } from 'zod';

/**
 * Secure configuration module.
 *
 * - Every secret is read ONLY here, on the server.
 * - Secrets are never logged; `describeConfig()` returns a redacted view.
 * - Missing optional integrations (LLM, database) put the app into an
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

  // ---- LLM (OpenAI-compatible chat completions with tool calling) -------
  LLM_PROVIDER: z.enum(['openai', 'gemini', 'openrouter', 'groq', 'custom']).optional(),
  LLM_API_KEY: optionalString,
  LLM_MODEL: optionalString,
  /** Optional second model on the same provider, tried when LLM_MODEL is overloaded (429/5xx). */
  LLM_FALLBACK_MODEL: optionalString,
  /** Only used when LLM_PROVIDER=custom. Must be https. */
  LLM_BASE_URL: optionalString,
  /**
   * Optional backup on a DIFFERENT provider, used when every model on the primary provider is
   * overloaded (e.g. a Gemini-wide "high demand" outage). Same provider names as LLM_PROVIDER.
   */
  LLM_BACKUP_PROVIDER: z.enum(['openai', 'gemini', 'openrouter', 'groq', 'custom']).optional(),
  LLM_BACKUP_API_KEY: optionalString,
  LLM_BACKUP_MODEL: optionalString,
  /** Only used when LLM_BACKUP_PROVIDER=custom. Must be https. */
  LLM_BACKUP_BASE_URL: optionalString,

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
  /** Upper bound of personalised briefs generated per scheduled run (API credit guard). */
  MAX_SCHEDULED_WORKSPACE_BRIEFS: z.coerce.number().int().min(0).max(500).default(25),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Set to "true" when running behind a reverse proxy (needed for correct client IPs in rate limiting). */
  TRUST_PROXY: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

/** One OpenAI-compatible chat-completions target. The API key never leaves the server. */
export interface LlmEndpoint {
  /** Short, non-secret label for logs and the UI, e.g. "gemini/gemini-2.5-flash". */
  label: string;
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export type AppConfig = z.infer<typeof EnvSchema> & {
  llmBaseUrl?: string;
  llmConfigured: boolean;
  /** Ordered failover chain: primary model, same-provider fallback model, backup provider. */
  llmEndpoints: LlmEndpoint[];
  coingeckoConfigured: boolean;
  databaseConfigured: boolean;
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

const LLM_PRESETS: Record<string, string> = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  openrouter: 'https://openrouter.ai/api/v1',
  groq: 'https://api.groq.com/openai/v1',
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

  const resolveBaseUrl = (provider: string | undefined, customUrl: string | undefined): string | undefined => {
    if (provider === 'custom') {
      return customUrl && /^https:\/\//.test(customUrl) ? customUrl.replace(/\/$/, '') : undefined;
    }
    return provider ? LLM_PRESETS[provider] : undefined;
  };
  const llmBaseUrl = resolveBaseUrl(env.LLM_PROVIDER, env.LLM_BASE_URL);

  const llmEndpoints: LlmEndpoint[] = [];
  if (env.LLM_PROVIDER && llmBaseUrl && env.LLM_API_KEY && env.LLM_MODEL) {
    const base = { provider: env.LLM_PROVIDER, baseUrl: llmBaseUrl, apiKey: env.LLM_API_KEY };
    llmEndpoints.push({ ...base, model: env.LLM_MODEL, label: `${env.LLM_PROVIDER}/${env.LLM_MODEL}` });
    if (env.LLM_FALLBACK_MODEL && env.LLM_FALLBACK_MODEL !== env.LLM_MODEL) {
      llmEndpoints.push({ ...base, model: env.LLM_FALLBACK_MODEL, label: `${env.LLM_PROVIDER}/${env.LLM_FALLBACK_MODEL}` });
    }
  }
  const backupBaseUrl = resolveBaseUrl(env.LLM_BACKUP_PROVIDER, env.LLM_BACKUP_BASE_URL);
  if (env.LLM_BACKUP_PROVIDER && backupBaseUrl && env.LLM_BACKUP_API_KEY && env.LLM_BACKUP_MODEL) {
    llmEndpoints.push({
      provider: env.LLM_BACKUP_PROVIDER,
      baseUrl: backupBaseUrl,
      apiKey: env.LLM_BACKUP_API_KEY,
      model: env.LLM_BACKUP_MODEL,
      label: `${env.LLM_BACKUP_PROVIDER}/${env.LLM_BACKUP_MODEL}`,
    });
  }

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
    llmBaseUrl,
    llmConfigured: llmEndpoints.length > 0,
    llmEndpoints,
    coingeckoConfigured: Boolean(env.COINGECKO_API_KEY),
    databaseConfigured: Boolean(env.DATABASE_URL),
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
    llm: {
      configured: config.llmConfigured,
      provider: config.LLM_PROVIDER ?? null,
      model: config.llmConfigured ? config.LLM_MODEL : null,
      // Labels only (provider/model), never keys or URLs.
      failoverChain: config.llmEndpoints.map((e) => e.label),
    },
    database: { configured: config.databaseConfigured },
    jobs: { enabled: config.JOBS_ENABLED, timezone: config.BRIEF_TIMEZONE },
    // RPC URL is not exposed: a custom one may embed a provider key.
    solana: { cluster: config.SOLANA_CLUSTER, customRpc: Boolean(config.SOLANA_RPC_URL) },
  };
}
