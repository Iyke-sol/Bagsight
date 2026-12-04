import pino from 'pino';
import { config } from '../config/env.js';

/**
 * Structured logger. Redacts anything that could carry a credential.
 * Never pass raw request headers or upstream URLs containing query secrets to the logger.
 */
export const logger = pino({
  level: config.NODE_ENV === 'test' ? 'silent' : config.LOG_LEVEL,
  redact: {
    paths: [
      '*.apiKey',
      '*.api_key',
      '*.authorization',
      '*.Authorization',
      '*["x-cg-pro-api-key"]',
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
      'headers',
      'config.COINGECKO_API_KEY',
      'config.LLM_API_KEY',
      'config.DATABASE_URL',
      'config.SESSION_SECRET',
    ],
    censor: '[redacted]',
  },
  base: { service: 'long-tail-api' },
});

const SECRET_PATTERNS: RegExp[] = [];
function buildPatterns() {
  if (SECRET_PATTERNS.length) return SECRET_PATTERNS;
  for (const v of [config.COINGECKO_API_KEY, config.LLM_API_KEY, config.SESSION_SECRET, config.DATABASE_URL]) {
    if (v && v.length >= 8) SECRET_PATTERNS.push(new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'));
  }
  return SECRET_PATTERNS;
}

/** Scrub any configured secret value out of an arbitrary string (defence in depth for error messages). */
export function scrubSecrets(text: string): string {
  let out = text;
  for (const p of buildPatterns()) out = out.replace(p, '[redacted]');
  return out.replace(/x_cg_pro_api_key=[^&\s]+/gi, 'x_cg_pro_api_key=[redacted]');
}
