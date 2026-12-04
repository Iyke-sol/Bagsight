import { config } from '../src/config/env.js';
import { coingeckoService } from '../src/services/coingecko/client.js';

/**
 * CLI diagnostic: verifies live connectivity and plan entitlement across all
 * CoinGecko Pro API endpoints used by LONG TAIL when `COINGECKO_API_KEY` is set.
 *
 * Run: `npm run verify:api --workspace server`
 */
const DEMO_SOL_TOKEN = 'So11111111111111111111111111111111111111112';
// Public Solana Foundation / Raydium authority example address for read-only verification
const PUBLIC_SOLANA_WALLET = '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1';

async function main() {
  if (!config.coingeckoConfigured) {
    console.log('[SKIP] COINGECKO_API_KEY is not set in server/.env. Set your Analyst key and re-run `npm run verify:api --workspace server`.');
    process.exit(0);
  }

  const checks: Array<{ name: string; fn: () => Promise<unknown> }> = [
    { name: 'GET /ping', fn: () => coingeckoService.ping() },
    { name: 'GET /key (API usage)', fn: () => coingeckoService.getApiUsage() },
    { name: 'GET /global (incl. Fear & Greed)', fn: () => coingeckoService.getGlobalMarket() },
    { name: 'GET /global/fear_and_greed_chart', fn: () => coingeckoService.getFearAndGreedChart('7') },
    { name: 'GET /onchain/wallets/{address}/balances?networks=solana', fn: () => coingeckoService.getWalletBalances(PUBLIC_SOLANA_WALLET, { perPage: 10 }) },
    { name: 'GET /onchain/wallets/{address}/pnl?networks=solana', fn: () => coingeckoService.getWalletPnl(PUBLIC_SOLANA_WALLET, { perPage: 10 }) },
    { name: 'GET /onchain/networks/solana/wallets/{address}/trades', fn: () => coingeckoService.getWalletTrades(PUBLIC_SOLANA_WALLET, { perPage: 5 }) },
    { name: 'GET /onchain/networks/solana/tokens/{address}', fn: () => coingeckoService.getTokenData(DEMO_SOL_TOKEN) },
    { name: 'GET /onchain/networks/solana/tokens/{address}/info', fn: () => coingeckoService.getTokenInfo(DEMO_SOL_TOKEN) },
    { name: 'GET /onchain/networks/solana/tokens/{address}/pools', fn: () => coingeckoService.getTopPoolsByToken(DEMO_SOL_TOKEN) },
    { name: 'GET /onchain/networks/solana/tokens/{address}/ohlcv/hour', fn: () => coingeckoService.getTokenOhlcv(DEMO_SOL_TOKEN, 'hour', { limit: 12 }) },
    { name: 'GET /onchain/networks/solana/trending_pools', fn: () => coingeckoService.getTrendingPools('24h') },
    { name: 'GET /rwas/markets?asset_type=stock', fn: () => coingeckoService.getRwaMarkets({ assetType: 'stock', perPage: 5 }) },
    { name: 'GET /rwas/issuers/list', fn: () => coingeckoService.getRwaIssuersList() },
    { name: 'GET /news', fn: () => coingeckoService.getNews({ perPage: 3 }) },
    { name: 'GET /insights', fn: () => coingeckoService.getInsights({ perPage: 3 }) },
  ];

  console.log('Verifying CoinGecko Pro API endpoints...\n');
  for (const c of checks) {
    try {
      await c.fn();
      console.log(`  [PASS] ${c.name}`);
    } catch (err) {
      console.log(`  [FAIL] ${c.name} -> ${(err as Error).message}`);
    }
  }
}

void main();
