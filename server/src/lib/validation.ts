import { z } from 'zod';

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_MAP: Record<string, number> = Object.fromEntries([...BASE58_ALPHABET].map((c, i) => [c, i]));

/** Decode base58 → byte length. Returns -1 on invalid characters. */
export function base58DecodedLength(input: string): number {
  if (!input) return -1;
  const bytes: number[] = [0];
  for (const ch of input) {
    const val = BASE58_MAP[ch];
    if (val === undefined) return -1;
    let carry = val;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j]! * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let leadingZeros = 0;
  for (const ch of input) {
    if (ch === '1') leadingZeros++;
    else break;
  }
  // strip high zero bytes produced by the algorithm
  while (bytes.length > 1 && bytes[bytes.length - 1] === 0) bytes.pop();
  const len = bytes.length === 1 && bytes[0] === 0 ? 0 : bytes.length;
  return len + leadingZeros;
}

/**
 * A Solana public key / mint address: base58, decodes to exactly 32 bytes.
 * Never accepts private keys (64 bytes) or seed phrases.
 */
export function isValidSolanaAddress(value: string): boolean {
  if (typeof value !== 'string') return false;
  const v = value.trim();
  if (v.length < 32 || v.length > 44) return false;
  if (!/^[1-9A-HJ-NP-Za-km-z]+$/.test(v)) return false;
  return base58DecodedLength(v) === 32;
}

/** Heuristic: does the input look like a secret the user must never paste? */
export function looksLikeSecret(value: string): boolean {
  const v = value.trim();
  const words = v.split(/\s+/);
  if (words.length >= 12 && words.every((w) => /^[a-z]+$/.test(w))) return true; // BIP-39 style phrase
  if (/^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(v) && base58DecodedLength(v) === 64) return true; // base58 secret key
  if (/^\[\s*\d{1,3}(\s*,\s*\d{1,3}){63}\s*\]$/.test(v)) return true; // JSON byte-array keypair
  return false;
}

export const solanaAddress = z
  .string()
  .trim()
  .refine((v) => !looksLikeSecret(v), {
    message: 'This looks like a private key or recovery phrase. Never share it. LONG TAIL only needs a public wallet address.',
  })
  .refine(isValidSolanaAddress, { message: 'Not a valid Solana address (expected base58, 32-byte public key).' });

export const coinId = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9][a-z0-9-_.]*$/i, 'Invalid id');

export const pageParam = z.coerce.number().int().min(1).max(50).default(1);
