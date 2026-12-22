import { coingeckoService } from './coingecko/client.js';
import { toNum } from './coingecko/types.js';
import { logger } from '../lib/logger.js';

/**
 * "Possible impostor" detection for long-tail Solana tokens.
 *
 * A held token is flagged when it is NOT listed on CoinGecko (no coin id) and another Solana
 * mint with the exact same symbol either IS listed on CoinGecko, or has far deeper pool
 * liquidity. This is a heuristic for the user's attention, never a verdict: copycats commonly
 * reuse a famous ticker, but two unrelated projects can also share one. The UI says so.
 *
 * Data: CoinGecko onchain pool search (`/onchain/search/pools`), already cached by the client.
 */

export interface ImpostorCandidate {
  address: string;
  symbol: string | null;
  name: string | null;
  coinId: string | null;
  /** Total pool TVL we observed for this token, USD (null when unknown). */
  poolTvlUsd: number | null;
}

export interface SearchToken {
  address: string;
  symbol: string;
  name: string;
  coinId: string | null;
  reserveUsd: number | null;
}

export interface ImpostorAssessment {
  suspected: true;
  /** The token that the held one appears to imitate. */
  likelyOriginal: { address: string; symbol: string; name: string; coinId: string | null; reserveUsd: number | null };
  reason: string;
}

/** Original must have at least this much liquidity, and this many times the held token's. */
const MIN_ORIGINAL_RESERVE_USD = 50_000;
const RESERVE_MULTIPLE = 20;

/** Pure decision rule (unit-tested). Returns null when there is no reason for suspicion. */
export function assessImpostor(token: ImpostorCandidate, results: SearchToken[]): ImpostorAssessment | null {
  if (token.coinId) return null; // listed on CoinGecko: treat as the real thing
  const sym = token.symbol?.trim().toLowerCase();
  if (!sym) return null;

  const ownTvl = token.poolTvlUsd ?? 0;
  const lookalikes = results.filter((r) => r.address !== token.address && r.symbol.trim().toLowerCase() === sym);
  if (lookalikes.length === 0) return null;

  // The "original" must always be materially more liquid: a listed coin with a tiny pool that
  // merely shares a ticker (e.g. two unrelated "FRANK" tokens) is not evidence of imitation.
  const credible = lookalikes
    .filter((r) => (r.reserveUsd ?? 0) >= Math.max(MIN_ORIGINAL_RESERVE_USD, ownTvl * RESERVE_MULTIPLE))
    .sort((a, b) => (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0));
  const listed = credible.find((r) => r.coinId);
  // Without a CoinGecko listing to anchor on, also require the same name, not just the ticker.
  const ownName = token.name?.trim().toLowerCase();
  const unlistedSameName = ownName ? credible.find((r) => r.name.trim().toLowerCase() === ownName) : undefined;
  const original = listed ?? unlistedSameName;
  if (!original) return null;

  const reason = listed
    ? `This mint is not listed on CoinGecko, but a different Solana mint with the same symbol (${original.symbol}) is listed as "${original.coinId}".`
    : `This mint is not listed on CoinGecko, and a different Solana mint with the same symbol (${original.symbol}) has far deeper pool liquidity.`;

  return {
    suspected: true,
    likelyOriginal: {
      address: original.address,
      symbol: original.symbol,
      name: original.name,
      coinId: original.coinId,
      reserveUsd: original.reserveUsd,
    },
    reason,
  };
}

/** Token-level view of a CoinGecko onchain pool search (base tokens only, de-duplicated). */
export async function searchSolanaTokensBySymbol(query: string): Promise<SearchToken[]> {
  const res = await coingeckoService.searchPools(query);
  const included = new Map<string, Record<string, unknown>>();
  for (const inc of res.data.included ?? []) included.set(inc.id, inc.attributes);

  // Keep the deepest pool per mint.
  const byMint = new Map<string, SearchToken>();
  for (const p of res.data.data) {
    const ref = p.relationships?.base_token?.data?.id ?? '';
    const address = ref.replace(/^solana_/, '');
    if (!address) continue;
    const attrs = included.get(ref);
    const reserveUsd = toNum(p.attributes.reserve_in_usd);
    const prev = byMint.get(address);
    if (prev && (prev.reserveUsd ?? 0) >= (reserveUsd ?? 0)) continue;
    byMint.set(address, {
      address,
      symbol: String(attrs?.symbol ?? p.attributes.name.split('/')[0]?.trim() ?? ''),
      name: String(attrs?.name ?? ''),
      coinId: (attrs?.coingecko_coin_id as string | null | undefined) ?? null,
      reserveUsd,
    });
  }
  return [...byMint.values()];
}

/**
 * Checks up to `maxChecks` unlisted candidates (callers pass them largest-first, so the
 * positions that matter most are checked within the API-credit budget). Failures are
 * swallowed per token: a search error means "not assessed", never "suspected".
 */
export async function detectImpostors(
  candidates: ImpostorCandidate[],
  maxChecks = 8,
  search: (symbol: string) => Promise<SearchToken[]> = searchSolanaTokensBySymbol,
): Promise<Map<string, ImpostorAssessment>> {
  const toCheck = candidates.filter((c) => !c.coinId && c.symbol?.trim()).slice(0, maxChecks);
  const out = new Map<string, ImpostorAssessment>();
  const settled = await Promise.allSettled(toCheck.map((c) => search(c.symbol!.trim())));
  settled.forEach((r, i) => {
    const c = toCheck[i]!;
    if (r.status !== 'fulfilled') {
      logger.debug({ token: c.address }, 'impostor check skipped: search failed');
      return;
    }
    const verdict = assessImpostor(c, r.value);
    if (verdict) out.set(c.address, verdict);
  });
  return out;
}
