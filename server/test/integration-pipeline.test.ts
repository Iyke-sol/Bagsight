import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { config } from '../src/config/env.js';
import { __resetForTests } from '../src/services/coingecko/http.js';
import { analyzeSolanaWallet } from '../src/services/walletIntelligence.js';
import { getHoldingIntelligence } from '../src/services/holdingIntelligence.js';
import { runIntelligenceAgent } from '../src/services/ai/agent.js';
import { generateMarketBriefing } from '../src/services/briefings.js';
import { getRwaOverview } from '../src/services/rwaIntelligence.js';

/**
 * Isolated automated integration tests verifying the full server data pipeline:
 *  - Header-based CoinGecko Pro authentication (`x-cg-pro-api-key`)
 *  - Solana wallet holdings + PnL + trades + multi-pool exit valuation
 *  - Holding intelligence + cited "Why did this token move?" + 400 LP-event fallback
 *  - Evidence-locked AI Agent tool execution & citation validation
 *  - RWA overview + Pre-IPO category resolution + mandatory non-spot disclosure
 *  - Morning/Evening Briefing generation & strict citation checking
 *  - Graceful degradation on upstream errors
 */

const TEST_WALLET = '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1';
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const THIN_MINT = '8J69rbLTzWWgUJziFY8jeu5tDwEPBwUz4pKBMr5rpump';

const originalFetch = globalThis.fetch;
const seenAuthHeaders: string[] = [];

beforeAll(() => {
  (config as { COINGECKO_API_KEY?: string; coingeckoConfigured: boolean }).COINGECKO_API_KEY = 'CG-TEST-ISOLATED-KEY';
  (config as { coingeckoConfigured: boolean }).coingeckoConfigured = true;
  __resetForTests();

  globalThis.fetch = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const headers = new Headers(init?.headers);
    const cgKey = headers.get('x-cg-pro-api-key');
    if (cgKey) seenAuthHeaders.push(cgKey);

    const p = url.pathname.replace(/^\/api\/v3/, '');

    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });

    if (p === `/onchain/wallets/${TEST_WALLET}/balances`) {
      return json({
        data: {
          id: TEST_WALLET,
          type: 'wallet_balance',
          attributes: {
            wallet_address: TEST_WALLET,
            total_value_usd: '42000',
            total_holdings: 2,
            networks: [{ network: 'solana', value_usd: '42000', holdings: 2, last_updated_at: '2026-12-04T11:00:00Z' }],
            balances: [
              {
                network: 'solana',
                address: SOL_MINT,
                token_type: 'native',
                name: 'Solana',
                symbol: 'SOL',
                decimals: 9,
                coingecko_coin_id: 'solana',
                balance_raw: '100000000000',
                balance: '100',
                price_usd: '180',
                value_usd: '18000',
                h24_price_change_percentage: '3.25',
                total_reserve_in_usd: '185000000',
              },
              {
                network: 'solana',
                address: THIN_MINT,
                token_type: 'spl',
                name: 'ThinMeme',
                symbol: 'THIN',
                decimals: 6,
                coingecko_coin_id: 'wojak-4',
                balance_raw: '24000000000000',
                balance: null, // exercises balance_raw / 10^decimals fallback!
                price_usd: '0.001',
                value_usd: '24000',
                h24_price_change_percentage: '-18.4',
                total_reserve_in_usd: '12000',
              },
            ],
          },
        },
      });
    }

    if (p === `/onchain/wallets/${TEST_WALLET}/pnl`) {
      return json({
        data: {
          id: TEST_WALLET,
          type: 'wallet_pnl',
          attributes: {
            wallet_address: TEST_WALLET,
            total_realized_pnl_usd: '5120.50',
            total_unrealized_pnl_usd: '-3400.00',
            total_tokens: 4,
            networks: [{ network: 'solana', realized_pnl_usd: '5120.50', unrealized_pnl_usd: '-3400.00', tokens: 4 }],
            token_stats: [
              {
                network: 'solana',
                address: THIN_MINT,
                name: 'ThinMeme',
                symbol: 'THIN',
                decimals: 6,
                realized_pnl_usd: '1200',
                unrealized_pnl_usd: '-4000',
                average_buy_price_usd: '0.001166',
                average_sell_price_usd: '0.0015',
                total_buy_count: 5,
                total_sell_count: 2,
                total_buy_token_amount: '30000000',
                total_sell_token_amount: '6000000',
                total_buy_usd: '35000',
                total_sell_usd: '9000',
              },
            ],
          },
        },
      });
    }

    if (p === `/onchain/networks/solana/wallets/${TEST_WALLET}/trades`) {
      return json({
        data: [
          {
            id: 'sol_trade_1',
            type: 'trade',
            attributes: {
              pool_address: 'PoolThin11111111111111111111111111111111111',
              pool_dex: 'pumpswap',
              block_number: 310000000,
              block_timestamp: '2026-12-03T10:00:00Z',
              tx_hash: '5xTxHashExample111111111111111111111111111111111111111111111111',
              tx_from_address: TEST_WALLET,
              kind: 'buy',
              from_token_address: SOL_MINT,
              to_token_address: THIN_MINT,
              from_token_amount: '50',
              to_token_amount: '10000000',
              price_from_in_usd: '180',
              price_to_in_usd: '0.0009',
              volume_in_usd: '9000',
              is_anomalous: false,
            },
          },
        ],
        meta: { next_cursor: null },
      });
    }

    if (p === `/onchain/networks/solana/wallets/${TEST_WALLET}/transfers`) {
      return json({ data: [], meta: { next_cursor: null } });
    }

    if (p.startsWith('/onchain/networks/solana/tokens/multi/')) {
      return json({
        data: [
          {
            id: `solana_${SOL_MINT}`,
            type: 'token',
            attributes: {
              address: SOL_MINT,
              name: 'Wrapped SOL',
              symbol: 'SOL',
              decimals: 9,
              image_url: 'https://assets.coingecko.com/sol.png',
              coingecko_coin_id: 'solana',
              total_supply: '580000000',
              price_usd: '180',
              fdv_usd: '104400000000',
              total_reserve_in_usd: '92500000',
              volume_usd: { h24: '850000000' },
              market_cap_usd: '86000000000',
            },
            relationships: { top_pools: { data: [{ id: 'solana_PoolSolUsdc', type: 'pool' }] } },
          },
          {
            id: `solana_${THIN_MINT}`,
            type: 'token',
            attributes: {
              address: THIN_MINT,
              name: 'ThinMeme',
              symbol: 'THIN',
              decimals: 6,
              image_url: null,
              coingecko_coin_id: 'wojak-4',
              total_supply: '1000000000',
              price_usd: '0.001',
              fdv_usd: '1000000',
              total_reserve_in_usd: '6000',
              volume_usd: { h24: '45000' },
              market_cap_usd: '1000000',
            },
            relationships: { top_pools: { data: [{ id: 'solana_PoolThinSol', type: 'pool' }] } },
          },
        ],
        included: [
          {
            id: 'solana_PoolSolUsdc',
            type: 'pool',
            attributes: {
              address: 'PoolSolUsdc',
              name: 'SOL / USDC',
              pool_fee_percentage: '0.05',
              base_token_liquidity_usd: '45000000',
              quote_token_liquidity_usd: '45000000',
              reserve_in_usd: '90000000',
              volume_usd: { h24: '520000000' },
            },
            relationships: {
              base_token: { data: { id: `solana_${SOL_MINT}`, type: 'token' } },
              quote_token: { data: { id: 'solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', type: 'token' } },
              dex: { data: { id: 'orca', type: 'dex' } },
            },
          },
          {
            id: 'solana_PoolThinSol',
            type: 'pool',
            attributes: {
              address: 'PoolThinSol',
              name: 'THIN / SOL',
              pool_fee_percentage: '0.3',
              base_token_liquidity_usd: '6000',
              quote_token_liquidity_usd: '6000',
              reserve_in_usd: '12000',
              volume_usd: { h24: '45000' },
            },
            relationships: {
              base_token: { data: { id: `solana_${THIN_MINT}`, type: 'token' } },
              quote_token: { data: { id: `solana_${SOL_MINT}`, type: 'token' } },
              dex: { data: { id: 'raydium', type: 'dex' } },
            },
          },
        ],
      });
    }

    if (p.endsWith('/pools') && p.includes('/tokens/')) {
      return json({ data: [], included: [] });
    }

    if (p.includes('/ohlcv/')) {
      return json({
        data: {
          id: 'ohlcv_1',
          type: 'ohlcv_request_response',
          attributes: {
            ohlcv_list: [
              [1796300000, 0.0012, 0.00125, 0.00095, 0.001, 45000],
              [1796285600, 0.00115, 0.00122, 0.0011, 0.0012, 38000],
            ],
          },
        },
      });
    }

    if (p === `/onchain/networks/solana/tokens/${THIN_MINT}`) {
      return json({
        data: {
          id: `solana_${THIN_MINT}`,
          type: 'token',
          attributes: {
            address: THIN_MINT,
            name: 'ThinMeme',
            symbol: 'THIN',
            decimals: 6,
            image_url: null,
            coingecko_coin_id: 'wojak-4',
            total_supply: '1000000000',
            price_usd: '0.001',
            fdv_usd: '1000000',
            total_reserve_in_usd: '6000',
            volume_usd: { h24: '45000' },
            market_cap_usd: '1000000',
          },
          relationships: { top_pools: { data: [{ id: 'solana_PoolThinSol', type: 'pool' }] } },
        },
      });
    }

    if (p === `/onchain/networks/solana/tokens/${THIN_MINT}/info`) {
      return json({
        data: {
          id: `solana_${THIN_MINT}`,
          type: 'token',
          attributes: {
            address: THIN_MINT,
            name: 'ThinMeme',
            symbol: 'THIN',
            decimals: 6,
            image_url: null,
            coingecko_coin_id: 'wojak-4',
            gt_score: 61.5,
            gt_score_details: { pool: 55, transaction: 68, creation: 80, info: 50, holders: 60 },
            holders: {
              count: 4210,
              distribution_percentage: { top_10: '44.2', '11_20': '12.1', '21_40': '10.0', rest: '33.7' },
            },
            mint_authority: 'no',
            freeze_authority: 'no',
            is_honeypot: 'unknown',
            developer_holding_percentage: '4.5',
          },
        },
      });
    }

    if (p === '/onchain/networks/solana/pools/PoolThinSol') {
      return json({
        data: {
          id: 'solana_PoolThinSol',
          type: 'pool',
          attributes: {
            address: 'PoolThinSol',
            name: 'THIN / SOL',
            pool_created_at: '2026-10-01T00:00:00Z',
            base_token_price_usd: '0.001',
            quote_token_price_usd: '180',
            base_token_liquidity_usd: '6000',
            quote_token_liquidity_usd: '6000',
            fdv_usd: '1000000',
            market_cap_usd: '1000000',
            reserve_in_usd: '12000',
            locked_liquidity_percentage: '95',
            price_change_percentage: { m5: '-0.5', m15: '-1.2', h1: '-3.4', h6: '-9.1', h24: '-18.4' },
            volume_usd: { h1: '8200', h24: '45000' },
            buy_volume_usd: { h1: '2100', h24: '16000' },
            sell_volume_usd: { h1: '6100', h24: '29000' },
            net_buy_volume_usd: { h1: '-4000', h24: '-13000' },
            transactions: { h24: { buys: 120, sells: 215, buyers: 88, sellers: 140 } },
          },
          relationships: { dex: { data: { id: 'raydium', type: 'dex' } } },
        },
      });
    }

    if (p === '/onchain/networks/solana/pools/PoolThinSol/liquidity_events') {
      // Simulate CoinGecko's documented 400 on Raydium pools (only PumpSwap/Meteora DAMM v2 supported)
      return json({ error_code: 10014, error_message: 'DEX not supported for liquidity_events' }, 400);
    }

    if (p.endsWith('/top_holders')) {
      return json({
        data: {
          id: `solana_${THIN_MINT}`,
          type: 'top_holder',
          attributes: {
            last_updated_at: '2026-12-04T10:00:00Z',
            holders: [
              {
                rank: 1,
                address: TEST_WALLET,
                label: 'Whale 1',
                amount: '24000000',
                percentage: '2.4',
                value: '24000',
                realized_pnl_usd: '1200',
                unrealized_pnl_usd: '-4000',
              },
            ],
          },
        },
      });
    }

    if (p.endsWith('/holders_chart')) {
      return json({
        data: {
          id: 'hc_1',
          type: 'token_holders_snapshot',
          attributes: {
            token_holders_list: [
              ['2026-11-04T00:00:00.000Z', 3900],
              ['2026-12-04T00:00:00.000Z', 4210],
            ],
          },
        },
      });
    }

    if (p.endsWith('/top_traders')) {
      return json({ data: { id: 'tt_1', type: 'top_trader', attributes: { traders: [] } } });
    }

    if (p === '/global') {
      return json({
        data: {
          active_cryptocurrencies: 17400,
          markets: 1480,
          total_market_cap: { usd: 3_150_000_000_000 },
          total_volume: { usd: 112_000_000_000 },
          market_cap_percentage: { btc: 56.4, eth: 10.2, sol: 3.8 },
          market_cap_change_percentage_24h_usd: 1.85,
          volume_change_percentage_24h_usd: 12.4,
          updated_at: 1796380000,
          fear_and_greed_index: { value: 62, sentiment: 'greed' },
        },
      });
    }

    if (p === '/global/fear_and_greed_chart') {
      return json({
        fear_and_greed: [
          [1795800000000, 54, 'neutral'],
          [1796380000000, 62, 'greed'],
        ],
      });
    }

    if (p === '/news') {
      return json([
        {
          title: 'Solana DEX liquidity expands across institutional RWA pairs',
          url: 'https://www.coingecko.com/news/solana-dex-liquidity',
          posted_at: '2026-12-04T08:30:00Z',
          source_name: 'CoinGecko News',
          related_coin_ids: ['solana', 'wojak-4'],
        },
      ]);
    }

    if (p === '/insights') {
      return json([
        {
          title: 'Long-Tail Memecoin Rotation Slows Amid Rising Liquidity Selectivity',
          description: 'Traders are concentrating volume in deeper Solana pools.',
          related_coin_ids: ['wojak-4'],
          posted_at: '2026-12-04T07:00:00Z',
        },
      ]);
    }

    if (p === '/onchain/networks/solana/trending_pools' || p === '/onchain/pools/megafilter') {
      return json({
        data: [
          {
            id: 'solana_PoolSolUsdc',
            type: 'pool',
            attributes: {
              address: 'PoolSolUsdc',
              name: 'SOL / USDC',
              pool_created_at: '2024-01-01T00:00:00Z',
              base_token_price_usd: '180',
              quote_token_price_usd: '1',
              fdv_usd: '104000000000',
              market_cap_usd: '86000000000',
              reserve_in_usd: '90000000',
              price_change_percentage: { h24: '3.25' },
              volume_usd: { h24: '520000000' },
              transactions: { h24: { buys: 42000, sells: 39000, buyers: 12000, sellers: 11500 } },
            },
            relationships: {
              base_token: { data: { id: `solana_${SOL_MINT}`, type: 'token' } },
              dex: { data: { id: 'orca', type: 'dex' } },
            },
          },
        ],
        included: [],
      });
    }

    if (p === '/rwas/markets') {
      const assetType = url.searchParams.get('asset_type') ?? 'stock';
      return json([
        {
          id: assetType === 'commodity' ? 'gold' : assetType === 'etf' ? 'spdr-s-p-500-etf' : 'nvidia',
          symbol: assetType === 'commodity' ? 'xau' : assetType === 'etf' ? 'spy' : 'nvda',
          name: assetType === 'commodity' ? 'Gold' : assetType === 'etf' ? 'SPDR S&P 500 ETF' : 'NVIDIA',
          asset_type: assetType,
          image: 'https://assets.coingecko.com/rwa.png',
          tokenized_market_data: {
            current_price: 142.5,
            market_cap: 85_000_000,
            total_volume: 12_400_000,
            high_24h: 145,
            low_24h: 140,
            price_change_24h: 2.1,
            price_change_percentage_24h: 1.49,
            last_updated: '2026-12-04T11:00:00Z',
            sparkline_in_7d: { price: [139, 141, 142.5] },
          },
        },
      ]);
    }

    if (p === '/rwas/issuers/list') {
      return json([
        { id: 'xstocks-ecosystem', name: 'xStocks' },
        { id: 'prestocks-ecosystem', name: 'PreStocks' },
      ]);
    }

    if (p === '/coins/categories/list') {
      return json([{ category_id: 'tokenized-pre-ipo-stocks', name: 'Tokenized Pre-IPO Stocks' }]);
    }

    if (p === '/coins/megafilter') {
      return json([
        {
          id: 'openai-prestocks',
          symbol: 'openai',
          name: 'OpenAI PreStocks',
          image: null,
          current_price: 155.2,
          market_cap: 4_200_000,
          market_cap_rank: 950,
          fully_diluted_valuation: 4_200_000,
          total_volume: 310_000,
          high_24h: 158,
          low_24h: 151,
          price_change_24h: 3.1,
          price_change_percentage_24h: 2.04,
          last_updated: '2026-12-04T11:00:00Z',
        },
      ]);
    }

    return json({ error: `Unhandled test path ${p}` }, 404);
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

describe('6. End-to-End Server Intelligence Pipeline', () => {
  it('analyzes a Solana wallet, sends x-cg-pro-api-key, computes Paper vs Exit gap ($42k paper vs ~$22.8k exit)', async () => {
    const report = await analyzeSolanaWallet(TEST_WALLET);

    expect(seenAuthHeaders).toContain('CG-TEST-ISOLATED-KEY');
    expect(report.holdings.length).toBe(2);

    // $18,000 SOL + $24,000 THIN (24M * $0.001 via balance_raw fallback!) = $42,000 Paper Value
    expect(report.summary.totalPaperValueUsd).toBeCloseTo(42_000, 0);

    // THIN has $24,000 paper value against only $6,000 SOL counter-side liquidity -> max recoverable < $6,000!
    // So portfolio exit value (~$17,991 SOL + ~$4,796 THIN = ~$22,787) is sharply lower than $42,000 paper!
    expect(report.summary.estimatedExitValueUsd).toBeGreaterThan(21_000);
    expect(report.summary.estimatedExitValueUsd).toBeLessThan(24_000);
    expect(report.summary.liquidationGapUsd).toBeGreaterThan(18_000);
    expect(report.summary.overallLiquidityRisk).toBe('critical');
  });

  it('retrieves Holding Intelligence, handles Raydium 400 LP-events gracefully, and validates Why-It-Moved citations', async () => {
    const detail = await getHoldingIntelligence(THIN_MINT);

    expect(detail.token.symbol).toBe('THIN');
    expect(detail.orderFlow.netBuyVolume24hUsd).toBe(-13_000);
    // LP events returned 400 for Raydium pool -> degraded gracefully with explanatory note!
    expect(detail.liquidityEvents.supported).toBe(false);
    expect(detail.liquidityEvents.note).toMatch(/PumpSwap and Meteora/i);

    expect(detail.whyItMoved.statements.length).toBeGreaterThanOrEqual(3);
    expect(detail.whyItMoved.validationSummary.valid).toBe(true);
    for (const st of detail.whyItMoved.statements) {
      expect(st.evidenceIds.length).toBeGreaterThan(0);
      expect(st.text).not.toMatch(/\bcaused by\b/i);
    }
  });

  it('runs the rule-based research agent with verified citations and zero rejected IDs', async () => {
    const agentRes = await runIntelligenceAgent({
      question: 'What should worry me in this wallet and which holding has the highest liquidity risk?',
      walletAddress: TEST_WALLET,
    });

    expect(agentRes.mode).toBe('rule_based_evidence');
    expect(agentRes.toolCalls.map((t) => t.tool)).toContain('inspect_wallet_portfolio');
    expect(agentRes.evidencePacket.items.length).toBeGreaterThanOrEqual(5);
    // Both halves of the question are answered: the paper vs exit gap and the riskiest holding.
    const text = agentRes.statements.map((s) => s.text).join(' ');
    expect(text).toMatch(/on paper/i);
    expect(text).toMatch(/most liquidity risk/i);
    // Every sentence carries at least one valid receipt; nothing was rejected.
    expect(agentRes.statements.every((s) => s.evidenceIds.length > 0)).toBe(true);
    expect(agentRes.validation.usedEvidenceIds.length).toBeGreaterThan(0);
    expect(agentRes.validation.rejectedCitationIds).toEqual([]);
    expect(agentRes.validation.rejectedUncitedCount).toBe(0);
  });

  it('classifies agent questions into the right intent', async () => {
    const { classifyAgentIntent } = await import('../src/services/ai/agent.js');
    const w = { hasWallet: true, hasToken: false };
    expect(classifyAgentIntent('What should worry me in this wallet?', w)).toBe('wallet_risks');
    expect(classifyAgentIntent('Which holding has the highest liquidity risk?', w)).toBe('riskiest_holding');
    expect(classifyAgentIntent('Why did my largest holding move over the last 24 hours?', w)).toBe('why_moved');
    expect(classifyAgentIntent('Which assets in this portfolio are experiencing unusual trading activity?', w)).toBe('unusual_activity');
    expect(classifyAgentIntent('Explain my portfolio paper value versus realistic exit value.', w)).toBe('paper_vs_exit');
    expect(classifyAgentIntent('Summarize current market sentiment, Fear & Greed, and RWA activity.', w)).toBe('rwa');
    expect(classifyAgentIntent('How is the market today?', { hasWallet: false, hasToken: false })).toBe('market');
  });

  it('retrieves RWA Stocks, Commodities, ETFs, and Pre-IPO category assets with mandatory disclosure', async () => {
    const rwa = await getRwaOverview();
    expect(rwa.stocks.length).toBe(1);
    expect(rwa.commodities.length).toBe(1);
    expect(rwa.etfs.length).toBe(1);
    expect(rwa.preIpo.assets.length).toBe(1);
    expect(rwa.preIpo.assets[0]?.name).toBe('OpenAI PreStocks');
    expect(rwa.disclosure).toMatch(/NOT official spot quotes/i);
  });

  it('generates a citation-verified Morning Briefing from live retrieved evidence', async () => {
    const brief = await generateMarketBriefing({
      edition: 'morning',
      walletAddress: TEST_WALLET,
    });

    expect(brief.fearGreedValue).toBe(62);
    expect(brief.sections.length).toBeGreaterThanOrEqual(4);
    for (const sec of brief.sections) {
      for (const st of sec.statements) {
        expect(st.evidenceIds.length).toBeGreaterThan(0);
      }
    }
  });
});
