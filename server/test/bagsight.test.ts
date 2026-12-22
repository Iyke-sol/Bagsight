import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { isValidSolanaAddress, looksLikeSecret, solanaAddress } from '../src/lib/validation.js';
import { analyzeHoldingLiquidation, summarizePortfolioLiquidation } from '../src/services/liquidation.js';
import {
  sanitizeCausalLanguage,
  validateCitedProse,
  validateStructuredStatements,
  type EvidencePacket,
} from '../src/services/evidence.js';
import { classifyWalletBehaviour } from '../src/services/archetype.js';
import { scrubSecrets } from '../src/lib/logger.js';
import { createApp } from '../src/app.js';
import { config } from '../src/config/env.js';
import { RWA_MANDATORY_DISCLOSURE } from '../src/services/rwaIntelligence.js';

describe('1. Solana Wallet Validation & Secret Rejection', () => {
  it('accepts valid 32-byte base58 Solana public addresses', () => {
    expect(isValidSolanaAddress('5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1')).toBe(true);
    expect(isValidSolanaAddress('So11111111111111111111111111111111111111112')).toBe(true);
    expect(isValidSolanaAddress('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).toBe(true);
  });

  it('rejects EVM addresses, malformed strings, and wrong byte lengths', () => {
    expect(isValidSolanaAddress('0x9642b23ed1e01df1092b92641051881a322f5d4e')).toBe(false);
    expect(isValidSolanaAddress('not-a-solana-wallet')).toBe(false);
    expect(isValidSolanaAddress('')).toBe(false);
  });

  it('detects and blocks recovery phrases and 64-byte keypairs', () => {
    const fakeSeed = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
    expect(looksLikeSecret(fakeSeed)).toBe(true);
    const parsed = solanaAddress.safeParse(fakeSeed);
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.message).toMatch(/private key or recovery phrase/i);
    }

    const fakeByteKeypair = `[${Array.from({ length: 64 }, () => 12).join(',')}]`;
    expect(looksLikeSecret(fakeByteKeypair)).toBe(true);
  });
});

describe('2. Paper Value vs Exit Value Engine (Signature Feature)', () => {
  it('distinguishes total pool TVL from counter-side executable liquidity on asymmetric pools', () => {
    // Mirrors real Pump.fun / concentrated pool: $5,248 token side + $112.11 SOL counter side = $5,361 TVL
    const res = analyzeHoldingLiquidation({
      tokenAddress: '2g4LS3y2myPe6vj9wTvoBE1wKqxvhnZPoZA9QU9upump',
      symbol: 'SORACAT',
      name: 'SORACAT',
      quantity: 148_234_225,
      priceUsd: 0.000006746,
      paperValueUsd: 1000,
      reportedTotalReserveUsd: 5361.1,
      pools: [
        {
          poolAddress: '7Dyotb31T3wmXzCkVvTERDDz2jvfTCCPmqQJxHHhCXyf',
          poolName: 'SORACAT / SOL',
          dexId: 'pump-fun',
          heldTokenIsBase: true,
          counterTokenAddress: 'So11111111111111111111111111111111111111112',
          tokenSideReserveUsd: 5248.99,
          counterSideReserveUsd: 112.11,
          totalPoolReserveUsd: 5361.1,
          volume24hUsd: 250,
          feeFraction: 0.01,
        },
      ],
    });

    expect(res.paperValueUsd).toBe(1000);
    expect(res.estimatedExitValueUsd).not.toBeNull();
    // Cannot extract more than $112.11 SOL counter-side reserve!
    expect(res.estimatedExitValueUsd!).toBeLessThan(112.11);
    expect(res.estimatedExitValueUsd!).toBeGreaterThan(80);
    expect(res.riskLevel).toBe('critical');
    expect(res.methodology).toBe('single_pool_amm_depth');
  });

  it('splits orders across multiple Solana pools via KKT optimal allocation', () => {
    const res = analyzeHoldingLiquidation({
      tokenAddress: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
      symbol: 'BONK',
      name: 'Bonk',
      quantity: 2_000_000_000,
      priceUsd: 0.000025,
      paperValueUsd: 50_000,
      reportedTotalReserveUsd: 2_000_000,
      pools: [
        {
          poolAddress: 'PoolRaydium111111111111111111111111111111111',
          poolName: 'BONK / SOL',
          dexId: 'raydium',
          heldTokenIsBase: true,
          counterTokenAddress: 'So11111111111111111111111111111111111111112',
          tokenSideReserveUsd: 600_000,
          counterSideReserveUsd: 600_000,
          totalPoolReserveUsd: 1_200_000,
          volume24hUsd: 4_500_000,
          feeFraction: 0.0025,
        },
        {
          poolAddress: 'PoolOrca22222222222222222222222222222222222',
          poolName: 'BONK / USDC',
          dexId: 'orca',
          heldTokenIsBase: true,
          counterTokenAddress: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
          tokenSideReserveUsd: 300_000,
          counterSideReserveUsd: 300_000,
          totalPoolReserveUsd: 600_000,
          volume24hUsd: 2_100_000,
          feeFraction: 0.003,
        },
      ],
    });

    expect(res.methodology).toBe('multi_pool_amm_depth');
    expect(res.routes.length).toBe(2);
    // Deeper Raydium pool receives ~2x the order flow of Orca pool
    expect(res.routes[0]!.allocatedPaperUsd).toBeGreaterThan(res.routes[1]!.allocatedPaperUsd);
    expect(res.estimatedExitValueUsd!).toBeGreaterThan(46_500);
    expect(res.estimatedExitValueUsd!).toBeLessThan(50_000);
  });

  it('never invents an exit price when liquidity data is missing', () => {
    const unverified = analyzeHoldingLiquidation({
      tokenAddress: 'ObscureMint111111111111111111111111111111111',
      symbol: 'OBSCURE',
      name: 'Obscure Token',
      quantity: 5000,
      priceUsd: 1.5,
      paperValueUsd: 7500,
      reportedTotalReserveUsd: 0,
      pools: [],
    });

    expect(unverified.methodology).toBe('insufficient_liquidity_data');
    expect(unverified.estimatedExitValueUsd).toBeNull();
    expect(unverified.riskLevel).toBe('unverified');
    expect(unverified.explanation).toMatch(/Insufficient liquidity data/);

    const summary = summarizePortfolioLiquidation([unverified]);
    expect(summary.totalPaperValueUsd).toBe(7500);
    expect(summary.estimatedExitValueUsd).toBe(0);
    expect(summary.unverifiedHoldingsCount).toBe(1);
    expect(summary.unverifiedPaperValueUsd).toBe(7500);
  });
});

describe('3. Evidence Packet & Strict Citation Validator', () => {
  const samplePacket: EvidencePacket = {
    packetId: 'pkt-test-1',
    subjectType: 'token',
    subjectId: 'So11111111111111111111111111111111111111112',
    generatedAt: '2026-12-04T10:00:00Z',
    items: [
      {
        id: 'EV-PRICE-1',
        source: 'CoinGecko Pro /tokens',
        subject: 'SOL',
        retrievedAt: '2026-12-04T10:00:00Z',
        metric: '24h Return',
        observedValue: '-6.40%',
        sourceRef: '/onchain/networks/solana/tokens/So11111111111111111111111111111111111111112',
      },
      {
        id: 'EV-FLOW-1',
        source: 'CoinGecko Pro /pools',
        subject: 'SOL',
        retrievedAt: '2026-12-04T10:00:00Z',
        metric: 'Net Buy Volume',
        observedValue: '-$4.2M',
        sourceRef: '/onchain/networks/solana/pools/abc',
      },
    ],
  };

  it('accepts valid citations, strips hallucinated IDs, drops uncited claims, and rewrites causal overreach', () => {
    const rawLlmOutput = [
      'SOL declined 6.40% over 24 hours, which was caused by -$4.2M net sell volume [EV-PRICE-1] [EV-FLOW-1] [EV-FAKE-999].',
      'Secretly whales on Mars bought 10 billion tokens with no citation.',
      'Insufficient evidence in retrieved CoinGecko data to verify off-chain CEX liquidations.',
    ].join('\n\n');

    const result = validateCitedProse(rawLlmOutput, samplePacket);
    expect(result.usedEvidenceIds).toEqual(['EV-PRICE-1', 'EV-FLOW-1']);
    expect(result.rejectedCitationIds).toEqual(['EV-FAKE-999']);
    expect(result.rejectedUncitedStatements.length).toBe(1);
    expect(result.rejectedUncitedStatements[0]).toMatch(/Mars/);
    expect(result.causalRewritesCount).toBeGreaterThanOrEqual(1);
    expect(result.cleanedText).toMatch(/coincided with/);
    expect(result.cleanedText).not.toMatch(/EV-FAKE-999/);
    expect(result.cleanedText).not.toMatch(/Mars/);
  });

  it('validates structured statements and rejects statements with only invalid IDs', () => {
    const check = validateStructuredStatements(
      [
        { text: 'Valid statement [EV-PRICE-1].', evidenceIds: ['EV-PRICE-1'] },
        { text: 'Hallucinated citation [EV-NOPE-1].', evidenceIds: ['EV-NOPE-1'] },
      ],
      samplePacket,
    );
    expect(check.acceptedStatements.length).toBe(1);
    expect(check.rejectedCitationIds).toEqual(['EV-NOPE-1']);
    expect(check.rejectedUncitedStatements.length).toBe(1);
  });

  it('rewrites causal overreach phrases deterministically', () => {
    const { sanitized, rewrites } = sanitizeCausalLanguage('The rally was directly caused by a listing and proves that demand surged.');
    expect(rewrites).toBe(2);
    expect(sanitized).not.toMatch(/caused by/i);
    expect(sanitized).not.toMatch(/proves that/i);
  });
});

describe('4. Deterministic Wallet Archetype Engine', () => {
  it('returns insufficient_history when fewer than 3 swaps exist', () => {
    const res = classifyWalletBehaviour({
      balances: [],
      totalPortfolioUsd: 0,
      pnl: null,
      trades: [],
    });
    expect(res.archetype).toBe('insufficient_history');
    expect(res.title).toMatch(/Insufficient History/i);
  });

  it('classifies high single-asset concentration deterministically', () => {
    const res = classifyWalletBehaviour({
      balances: [
        {
          network: 'solana',
          address: 'So11111111111111111111111111111111111111112',
          token_type: 'native',
          name: 'Solana',
          symbol: 'SOL',
          decimals: 9,
          coingecko_coin_id: 'solana',
          balance_raw: '100000000000',
          balance: '100',
          price_usd: '180',
          value_usd: '18000',
          h24_price_change_percentage: '2.1',
          total_reserve_in_usd: '250000000',
        },
        {
          network: 'solana',
          address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
          token_type: 'spl',
          name: 'USD Coin',
          symbol: 'USDC',
          decimals: 6,
          coingecko_coin_id: 'usd-coin',
          balance_raw: '2000000000',
          balance: '2000',
          price_usd: '1',
          value_usd: '2000',
          h24_price_change_percentage: '0.01',
          total_reserve_in_usd: '500000000',
        },
      ],
      totalPortfolioUsd: 20_000,
      pnl: {
        wallet_address: '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1',
        total_realized_pnl_usd: '450',
        total_unrealized_pnl_usd: '3200',
        total_tokens: 2,
        networks: [],
        token_stats: [
          {
            network: 'solana',
            address: 'So11111111111111111111111111111111111111112',
            name: 'Solana',
            symbol: 'SOL',
            decimals: 9,
            realized_pnl_usd: '450',
            unrealized_pnl_usd: '3200',
            average_buy_price_usd: '148',
            average_sell_price_usd: '165',
            total_buy_count: 4,
            total_sell_count: 1,
            total_buy_token_amount: '110',
            total_sell_token_amount: '10',
            total_buy_usd: '16280',
            total_sell_usd: '1650',
          },
        ],
      },
      trades: [],
    });

    expect(res.archetype).toBe('high_concentration_holder');
    expect(res.triggeredRules[0]?.ruleId).toBe('R-CONC-DOMINANCE');
  });
});

describe('5. Backend API Security, Validation & Zero-Dummy-Data Honesty', () => {
  const app = createApp();

  it('serves /api/health and redacted /api/system/status with signed workspace cookie', async () => {
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.ok).toBe(true);
    expect(health.headers['set-cookie']?.[0]).toMatch(/lt_ws=.*HttpOnly/i);

    const sys = await request(app).get('/api/system/status');
    expect(sys.status).toBe(200);
    expect(JSON.stringify(sys.body)).not.toMatch(/x-cg-pro-api-key=|SESSION_SECRET/i);
  });

  it('validates wallet addresses and blocks recovery phrases on /api/wallets/validate', async () => {
    const bad = await request(app).post('/api/wallets/validate').send({ address: '0x12345' });
    expect(bad.status).toBe(400);
    expect(bad.body.valid).toBe(false);

    const seed = await request(app)
      .post('/api/wallets/validate')
      .send({ address: 'witch collapse practice feed shame open despair creek road again ice least' });
    expect(seed.status).toBe(400);
    expect(seed.body.message).toMatch(/private key or recovery phrase/i);

    const good = await request(app)
      .post('/api/wallets/validate')
      .send({ address: '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1' });
    expect(good.status).toBe(200);
    expect(good.body.valid).toBe(true);
  });

  it('rejects /api/cron/* without the right secret, and when no secret is configured', async () => {
    const before = config.CRON_SECRET;
    try {
      config.CRON_SECRET = undefined;
      const unset = await request(app).get('/api/cron/morning').set('Authorization', 'Bearer undefined');
      expect(unset.status).toBe(401);

      config.CRON_SECRET = 'test-cron-secret-1234567890';
      expect((await request(app).get('/api/cron/morning')).status).toBe(401);
      expect((await request(app).get('/api/cron/morning').set('Authorization', 'Bearer wrong')).status).toBe(401);
      // Right secret passes the check; an unknown job name is then a validation error.
      const ok = await request(app).get('/api/cron/unknown').set('Authorization', `Bearer ${config.CRON_SECRET}`);
      expect(ok.status).toBe(400);
    } finally {
      config.CRON_SECRET = before;
    }
  });

  it('redacts query secrets from error messages', () => {
    expect(scrubSecrets('Failed GET https://pro-api.coingecko.com/api/v3/ping?x_cg_pro_api_key=CG-SECRET12345')).not.toContain(
      'CG-SECRET12345',
    );
  });

  it('includes mandatory RWA non-spot / non-brokerage disclosure text', () => {
    expect(RWA_MANDATORY_DISCLOSURE).toMatch(/aggregated on-chain tokenized market/i);
    expect(RWA_MANDATORY_DISCLOSURE).toMatch(/NOT official spot/i);
  });
});

describe('formatPrice (why-it-moved text)', async () => {
  const { formatPrice } = await import('../src/services/holdingIntelligence.js');
  it('never uses scientific notation for tiny long-tail prices', () => {
    expect(formatPrice(0.00095036)).toBe('0.0009504');
    expect(formatPrice(0.0000000123456)).toBe('0.00000001235');
    expect(formatPrice(0.5)).toBe('0.500000');
    expect(formatPrice(131.5)).toBe('131.5000');
    for (const v of [1e-3, 4.2e-7, 9.99e-12]) expect(formatPrice(v)).not.toMatch(/e/i);
  });
});
