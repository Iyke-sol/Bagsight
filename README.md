# Bagsight
### Solana Portfolio Intelligence & Liquidity-Adjusted Analytics

> *"Know what your portfolio is worth, what you can actually exit with, and why the market is moving."*

Built for the **CoinGecko API × Superteam Long Tail Hackathon** (Consumer Apps Track).

Paste any Solana wallet address and Bagsight tells you two numbers: what the portfolio is worth on paper, and what you could realistically sell it for given the liquidity in Solana DEX pools right now. A research agent explains what moved each holding in plain English, and every sentence links to the CoinGecko data behind it. Everything is computed from live CoinGecko data with fixed rules; no AI model is involved.

## Try it

Live app: **https://bagsight-fsp6.onrender.com**

1. Paste a public Solana wallet address on the Overview page, or open this example wallet directly: [bagsight-fsp6.onrender.com/?wallet=FHpc…7wCT](https://bagsight-fsp6.onrender.com/?wallet=FHpcNSe6tb2n15bAdq4BkeYWGyZKFD7yLYrH92ng7wCT)
2. Read the headline ("Worth $X on paper. Realistically sellable for $Y.") and open Portfolio to see which holdings have no exit liquidity and which look like copycat tokens.
3. Click any token to see why it moved, then click an `EV-…` receipt to see the exact CoinGecko data behind the sentence.
4. Open the Research Agent and ask "What should worry me in this wallet?"

No sign-up and no wallet connection. Bagsight only reads public data.

## Screenshots

| Paper value vs exit value | Holdings, exit liquidity and a possible impostor |
|---|---|
| ![Overview: worth $131,528 on paper, realistically sellable for $7,066](docs/screenshots/1-overview.png) | ![Portfolio table with a "Possible impostor" badge on a copycat pippin token](docs/screenshots/2-portfolio-impostor.png) |

| Why a token moved, with its receipts | On a phone (393px) |
|---|---|
| ![Token page with the cited "Why did this token move?" summary and the evidence drawer open](docs/screenshots/3-why-it-moved-receipts.png) | <img src="docs/screenshots/4-mobile.png" alt="The paper vs exit headline on an iPhone-sized screen" width="260"> |

## How CoinGecko API is used

CoinGecko data drives every number in the app. The server calls the CoinGecko Pro API (Analyst plan, `x-cg-pro-api-key` header) through one cached, rate-limited client, and the browser never calls CoinGecko directly.

| Feature | CoinGecko data behind it |
|---|---|
| Holdings, paper value, PnL, trades | Onchain wallet balances, wallet PnL, wallet trades and transfers for the Solana address |
| Exit value | Each token's Solana pools with reserve composition, so the app can measure the counter-side liquidity a seller would actually receive |
| "Why did this token move?" | Token data and info (GT score, mint and freeze authority), pool buy/sell volume, liquidity add/remove events, top holders and top traders, holders chart, OHLCV, coin news and insights, global market and Fear &amp; Greed |
| Possible impostor badge | Onchain pool search by symbol, comparing the held mint with listed or far deeper tokens of the same name |
| RWA tab | RWA list, markets, issuers, tickers and market charts for tokenized stocks, commodities, ETFs and pre-IPO proxies |
| Overview market panel, briefs, alerts | Global market data, trending Solana pools, news, and token prices for watchlist alerts |

When CoinGecko has no data for something (for example a pool with no recorded depth), the app shows "Insufficient data" and does not estimate it. Every screen that shows this data carries the "Data by CoinGecko API" attribution. The full endpoint list is in [section 8](#8-verified-coingecko-pro-api-endpoints--plan-notes).

## How Solana is used

Bagsight is built around Solana on-chain data:

- The input is a Solana wallet address (validated as base58). The app reads that wallet's SPL token balances, swaps, transfers and PnL from Solana on-chain data, indexed by CoinGecko under the network ID `solana`.
- Exit value is computed from the liquidity in the Solana DEX pools each token trades in (for example Raydium and PumpSwap pools, or any other Solana DEX that CoinGecko indexes), including how much SOL or stablecoin is on the other side of each pool.
- Token pages use Solana-specific data: mint and freeze authority, SPL holder distribution, top traders, and liquidity events on Solana pools.
- Impostor detection compares Solana mint addresses, because copycat tokens on Solana reuse a well-known ticker under a different mint.

The app is read-only by design: it never asks for a wallet connection, a signature or a private key, and it rejects anything that looks like a seed phrase. Any direct Solana RPC code defaults to devnet (`SOLANA_CLUSTER=devnet`). The wallet data itself is mainnet data, read through CoinGecko's index.

---

## 1. Architecture Overview

Bagsight is a monorepo (`npm` workspaces) with strict separation between the browser client, secure API gateway, CoinGecko data layer, deterministic analytical engines, a rule-based research agent, and PostgreSQL persistence:

```text
hackathon/
├── package.json                     # Workspace scripts (dev, build, test, typecheck, audit:secrets)
├── .env.example                     # Redacted server configuration template
├── scripts/
│   └── check-bundle-secrets.mjs     # Production bundle scanner verifying zero leaked keys/headers
├── server/                          # Node.js + TypeScript + Express 5 + Prisma + node-cron
│   ├── prisma/schema.prisma         # PostgreSQL schema (Workspaces, WalletProfiles, Watchlist, Alerts, Briefings)
│   ├── scripts/
│   │   ├── local-postgres.ts        # Zero-Docker local PostgreSQL launcher (`embedded-postgres`)
│   │   └── verify-endpoints.ts      # Live CoinGecko Pro API entitlement & endpoint verifier
│   ├── src/
│   │   ├── config/env.ts            # Zod environment validator & redacted status descriptor
│   │   ├── db/client.ts             # Prisma client & honest database reachability health check
│   │   ├── lib/                     # Base58 Solana validator, secret-phrase blocker, LRU TTL cache, Pino redactor
│   │   ├── middleware/              # HMAC-SHA256 HttpOnly workspace session cookie (`lt_ws`)
│   │   ├── services/
│   │   │   ├── coingecko/           # Verified Pro API v3 HTTP client, sliding-window limiter, G1 WebSocket stream
│   │   │   ├── liquidation.ts       # KKT multi-pool AMM Paper Value vs Exit Value engine
│   │   │   ├── evidence.ts          # EvidencePacket schema & strict [EV-...] citation validator
│   │   │   ├── archetype.ts         # Deterministic rule-based wallet behaviour & archetype engine
│   │   │   ├── walletIntelligence.ts# Solana holdings, PnL, trades, transfers & OHLCV performance curve
│   │   │   ├── holdingIntelligence.ts# Token deep-dive & cited "Why did this token move?" synthesis
│   │   │   ├── rwaIntelligence.ts   # Tokenized Stocks, Commodities, ETFs, Pre-IPO & Issuers
│   │   │   ├── watchlistAlerts.ts   # Persistent watchlist & real-data alert evaluation
│   │   │   ├── briefings.ts         # Morning & Evening market briefings with evidence citations
│   │   │   └── ai/                  # Rule-based research agent (intent rules + cited answer templates)
│   │   ├── workers/scheduler.ts     # Scheduled Morning/Evening brief & alert/cache cron jobs
│   │   └── routes/api.ts            # Validated, rate-limited REST + SSE endpoints
│   └── test/                        # Vitest unit, pipeline & EmbeddedPostgres persistence suites
└── web/                             # React + TypeScript + Vite + Tailwind CSS v4 + Recharts
    └── src/
        ├── components/              # Institutional dark-first terminal shell, receipts drawer, cards
        ├── context/                 # Shared status, wallet report & notification state
        ├── lib/                     # Typed `/api` client, client-side base58/secret guard, formatters
        └── pages/                   # Overview, Portfolio, Holding Detail, Wallet, RWA, Watchlist, Briefs, Agent, Settings
```

---

## 2. Signature Capabilities

1. **Paper Value vs. Realistic Exit Value (`server/src/services/liquidation.ts`)**
   - Distinguishes two-sided pool TVL (`reserve_in_usd`) from actual **counter-side executable exit liquidity** (`quote_token_liquidity_usd` / `base_token_liquidity_usd` via `include_composition=true`).
   - Solves Karush–Kuhn–Tucker (KKT) optimal order splitting across discovered Solana DEX pools under hyperbolic constant-product / concentrated-reserve execution, accounting for pool swap fees, non-SOL/non-stablecoin second-hop haircuts, and stagnant 24h turnover.
   - Displays `"Insufficient liquidity data"` instead of inventing an exit price whenever on-chain pool depth is absent.

2. **Rule-Based Research Agent & Citation Validator (`server/src/services/evidence.ts`, `server/src/services/ai/agent.ts`)**
   - No language model: keyword rules classify the question (wallet risks, riskiest holding, why it moved, unusual activity, paper vs exit, market, RWA), and answers are written from sentence templates filled with live data.
   - Operates strictly through 5 read-only server tools (`inspect_wallet_portfolio`, `inspect_holding_intelligence`, `inspect_global_market_and_news`, `inspect_solana_trending_pools`, `inspect_rwa_markets`).
   - Every factual sentence must carry bracketed `[EV-...]` IDs verified against the request's `EvidencePacket`. Invalid IDs are stripped, uncited claims are dropped, and causal overreach (`"caused by"`, `"proves that"`) is rewritten to correlation-safe phrasing (`"coincided with"`, `"available evidence suggests"`).

3. **Deterministic Rule-Based Wallet Archetypes (`server/src/services/archetype.ts`)**
   - No AI involved: evaluates matched round-trip holding durations, launchpad DEX share, swap cadence, token win rate, profit factor, and single-asset concentration to classify wallets (`Sniper`, `Active Trader`, `Rotator`, `High-Concentration Holder`, `Long-Term Holder`, `Balanced On-Chain Participant`, or `Insufficient History to Classify Wallet`).

4. **Real-World Asset (RWA) Intelligence (`server/src/services/rwaIntelligence.ts`)**
   - Covers Tokenized Stocks, Tokenized Commodities, Tokenized ETFs, Tokenized Pre-IPO Equity proxies, and RWA Issuers with clear disclosure that CoinGecko RWA prices represent aggregated on-chain tokenized markets rather than traditional exchange spot quotes.

---

## 3. Environment Variables & Credentials Setup

Copy `.env.example` to `server/.env` (never commit `server/.env` or place secrets in `web/`):

```powershell
Copy-Item .env.example server\.env
```

| Variable | Required | Description |
| :--- | :---: | :--- |
| `COINGECKO_API_KEY` | **Yes** | CoinGecko Analyst / Pro API key (sent strictly via `x-cg-pro-api-key` header on the server). |
| `COINGECKO_BASE_URL` | No | Defaults to `https://pro-api.coingecko.com/api/v3` (validated against official `coingecko.com` hosts). |
| `COINGECKO_WS_ENABLED` | No | `true` to enable server-side `wss://stream.coingecko.com/v1` (`G1`) streaming; `false` (default) uses cached REST polling. |
| `DATABASE_URL` | **For Persistence** | PostgreSQL connection URL used by Prisma for watchlists, custom wallet names, alert rules/notifications, and stored briefings. |
| `SESSION_SECRET` | **In Prod** | Random string (`>= 32` chars) used to HMAC-sign the `HttpOnly` workspace cookie (`lt_ws`). |
| `SOLANA_CLUSTER` | No | `devnet` (default) \| `testnet` \| `mainnet-beta` \| `localnet`. Governs our own Solana RPC usage; CoinGecko's onchain index is mainnet regardless. |
| `SOLANA_RPC_URL` | No | Server-side RPC override; defaults to the public endpoint for `SOLANA_CLUSTER`. |
| `CORS_ORIGINS` | No | Comma-separated allowed browser origins (default `http://localhost:5173,http://127.0.0.1:5173`). |
| `JOBS_ENABLED` | No | `true` (default) enables scheduled Morning (`0 7 * * *`) & Evening (`0 19 * * *`) brief and alert (`*/10 * * * *`) cron jobs. |

---

## 4. Database Setup (PostgreSQL + Prisma)

### Option A — External / Managed PostgreSQL (Neon, Supabase, Railway, RDS, Local Postgres)
1. Set `DATABASE_URL` in `server/.env`.
2. Push the Prisma schema:
   ```powershell
   npm run db:push --workspace server
   ```

### Option B — Zero-Docker Embedded Local PostgreSQL (Included for Local Dev)
If Docker or local PostgreSQL is not installed on your machine, start the included embedded PostgreSQL 16 server in a dedicated terminal:
```powershell
npm run db:local --workspace server
```
Copy the printed `DATABASE_URL` (`postgresql://postgres:postgres@127.0.0.1:5433/bagsight?schema=public`) into `server/.env`, then run:
```powershell
npm run db:push --workspace server
```

> **Honesty Guarantee:** When `DATABASE_URL` is unconfigured or unreachable, Bagsight never fakes persistence in memory — `/api/system/status` and the UI explicitly report PostgreSQL as offline with setup instructions.

---

## 5. Running Locally

1. **Install dependencies:**
   ```powershell
   npm install
   ```

2. **(Optional) Verify CoinGecko Analyst API Entitlements:**
   ```powershell
   npm run verify:api --workspace server
   ```

3. **Start Backend (`http://127.0.0.1:8787`) & Frontend (`http://localhost:5173`):**
   - Terminal 1 (Backend):
     ```powershell
     npm run dev:server
     ```
   - Terminal 2 (Frontend):
     ```powershell
     npm run dev:web
     ```

---

## 6. Testing, Production Build & Security Verification

```powershell
# Run unit, pipeline, and EmbeddedPostgres persistence tests
npm test

# Build both server (tsc) and web (Vite) for production
npm run build

# Scan compiled frontend assets in web/dist to confirm zero leaked secrets/headers
npm run audit:secrets
```

---

## 7. Production Deployment Requirements

### Render (recommended, one service)

`render.yaml` is a Render Blueprint: **New → Blueprint →** pick this repo. It creates:

- **`bagsight`** web service: builds both workspaces, syncs the Prisma schema on start, and serves the API **and** the built web app from one origin (`/api/*` = API, everything else = the app). One origin keeps the HttpOnly workspace cookie working; the server always accepts its own origin, so `CORS_ORIGINS` is not needed.
- **`bagsight-db`** Postgres, wired in as `DATABASE_URL`. `SESSION_SECRET` is generated by Render.

Render asks for one secret when the Blueprint is created: `COINGECKO_API_KEY`. Enter it in the Render dashboard only. No AI model or AI API key is used; every number and sentence comes from CoinGecko data and fixed rules.

**Hosting plan.** The web service runs on Render's paid **Starter** plan (`plan: starter` in `render.yaml`). It stays running, so pages load without a wake-up delay, and the morning and evening briefs and the 10-minute alert checks run on schedule. On the free plan the service would sleep after 15 minutes without visitors. The database has its own plan; check Render's current limits for it.

### Deploy on Vercel

`vercel.json` serves the web app as static files and runs the Express API as one function (`api/index.mjs`), on the same domain.

1. Import the repo in Vercel. The build settings come from `vercel.json`.
2. In **Storage**, create a Neon Postgres database and connect it to the project. It sets `DATABASE_URL` and `DATABASE_URL_UNPOOLED`.
3. In **Settings → Environment Variables**, add `COINGECKO_API_KEY`, `SESSION_SECRET` (32+ random characters) and `CRON_SECRET` (16+ random characters). Do not set `NODE_ENV`.
4. Redeploy to production. The production build also syncs the database schema.

Differences from Render: Vercel Cron generates the briefs (07:00 and 19:00 UTC, within the hour on the Hobby plan). Alerts are checked with each brief instead of every 10 minutes, because Hobby cron jobs run at most once a day. Caches and rate limits are kept per function instance.

### Other hosts

- Any persistent Node.js `>= 20.10` host works: `npm ci --include=dev && npm run build`, then `npm run db:push --workspace server -- --skip-generate && npm run start --workspace server` with `NODE_ENV=production`, `HOST=0.0.0.0`, `TRUST_PROXY=true` (behind a proxy), `SESSION_SECRET`, `COINGECKO_API_KEY` and `DATABASE_URL`.
- To host the frontend separately instead, deploy `web/dist`, route `/api/*` to the backend, and add the frontend origin to `CORS_ORIGINS`. The workspace cookie is `SameSite=Lax`, so the two must share a site.

---

## 8. Verified CoinGecko Pro API Endpoints & Plan Notes

All endpoints target `https://pro-api.coingecko.com/api/v3` using header `x-cg-pro-api-key`:
- **Wallet (Analyst+):** `/onchain/wallets/{address}/balances`, `/onchain/wallets/{address}/pnl`, `/onchain/networks/solana/wallets/{address}/trades`, `/onchain/networks/solana/wallets/{address}/transfers` *(SPL tokens only; native SOL transfers are excluded by CoinGecko).*
- **Tokens & Pools:** `/onchain/networks/solana/tokens/{address}`, `/onchain/networks/solana/tokens/multi/{addresses}`, `/onchain/networks/solana/tokens/{address}/info`, `/onchain/simple/networks/solana/token_price/{addresses}`, `/onchain/networks/solana/tokens/{token_address}/pools`, `/onchain/networks/solana/pools/{address}`, `/onchain/networks/solana/pools/{pool_address}/liquidity_events` *(supported by CoinGecko on Solana PumpSwap & Meteora DAMM v2; other DEXes gracefully report unsupported event feed)*, `/onchain/networks/solana/tokens/{token_address}/ohlcv/{timeframe}`.
- **Holders & Discovery (Analyst+):** `/onchain/networks/solana/tokens/{address}/top_holders` *(max `holders=40` on Solana)*, `/onchain/networks/solana/tokens/{token_address}/holders_chart`, `/onchain/networks/solana/tokens/{token_address}/top_traders`, `/onchain/networks/solana/trending_pools`, `/onchain/pools/megafilter`, `/coins/megafilter`, `/onchain/search/pools`.
- **RWA & Narratives:** `/rwas/list`, `/rwas/markets` *(`asset_type`: `stock | commodity | etf`; Pre-IPO proxies resolved via `/coins/categories/list` + `/coins/megafilter` and `/rwas/issuers/list`)*, `/rwas/{id}`, `/rwas/{id}/tickers`, `/rwas/{id}/market_chart` *(auto-granularity used since explicit `interval=5m` is Enterprise-only)*, `/rwas/issuers/list`, `/rwas/issuers/{id}`, `/news`, `/insights`, `/global`, `/global/fear_and_greed_chart`, `/key`, `/ping`.
