import { describe, expect, it } from 'vitest';
import { classifyWalletBehaviour } from '../src/services/archetype.js';
import type { WalletPnlResponse, WalletTradeItem } from '../src/services/coingecko/types.js';

/** Synthetic shapes only (logic test); never used by src/. */
const SOL = 'So11111111111111111111111111111111111111112';

function trades(count: number, spacingMs: number): WalletTradeItem[] {
  const start = Date.parse('2026-12-01T00:00:00Z');
  return Array.from({ length: count }, (_, i) => ({
    id: `t${i}`,
    type: 'trade',
    attributes: {
      block_timestamp: new Date(start + i * spacingMs).toISOString(),
      pool_dex: 'raydium',
      kind: i % 2 === 0 ? 'buy' : 'sell',
      from_token_address: i % 2 === 0 ? SOL : `Tok${i % 7}`,
      to_token_address: i % 2 === 0 ? `Tok${i % 7}` : SOL,
    },
  })) as unknown as WalletTradeItem[];
}

function pnl(buys: number, sells: number): WalletPnlResponse['data']['attributes'] {
  return {
    total_realized_pnl_usd: '100',
    total_unrealized_pnl_usd: '0',
    token_stats: [{ total_buy_count: buys, total_sell_count: sells, realized_pnl_usd: '100' }],
  } as unknown as WalletPnlResponse['data']['attributes'];
}

const base = { balances: [], totalPortfolioUsd: 1000 };

describe('High-Frequency Bot archetype', () => {
  it('labels machine-scale lifetime swap counts as a bot, whatever the sample looks like', () => {
    const r = classifyWalletBehaviour({ ...base, pnl: pnl(20_855_227, 20_818_253), trades: trades(20, 6 * 3_600_000) });
    expect(r.archetype).toBe('high_frequency_bot');
    expect(r.triggeredRules.map((x) => x.ruleId)).toContain('R-BOT-LIFETIME');
  });

  it('labels a sustained machine pace as a bot (300 swaps in ~3 hours)', () => {
    const r = classifyWalletBehaviour({ ...base, pnl: pnl(500, 500), trades: trades(300, 36_000) });
    expect(r.archetype).toBe('high_frequency_bot');
    expect(r.triggeredRules.map((x) => x.ruleId)).toContain('R-BOT-PACE');
  });

  it('does not label a busy human trader as a bot (100 swaps over ~4 days)', () => {
    const r = classifyWalletBehaviour({ ...base, pnl: pnl(400, 380), trades: trades(100, 3_600_000) });
    expect(r.archetype).not.toBe('high_frequency_bot');
  });

  it('does not treat a short burst of a few swaps as machine pace', () => {
    const r = classifyWalletBehaviour({ ...base, pnl: pnl(30, 25), trades: trades(10, 1000) });
    expect(r.archetype).not.toBe('high_frequency_bot');
  });
});
