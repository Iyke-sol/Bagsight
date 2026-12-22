import crypto from 'node:crypto';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { config, describeConfig } from '../config/env.js';
import { checkDatabaseHealth } from '../db/client.js';
import { AppError, notConfigured } from '../lib/errors.js';
import { coinId, solanaAddress } from '../lib/validation.js';
import { coingeckoService } from '../services/coingecko/client.js';
import { getClientStats, getEndpointHealth } from '../services/coingecko/http.js';
import { toNum } from '../services/coingecko/types.js';
import { liveStream } from '../services/coingecko/ws.js';
import { analyzeSolanaWallet } from '../services/walletIntelligence.js';
import { getHoldingIntelligence, warmHoldingIntelligence } from '../services/holdingIntelligence.js';
import { runIntelligenceAgent, SUGGESTED_AGENT_QUESTIONS } from '../services/ai/agent.js';
import { getRwaAssetDetail, getRwaIssuerDetail, getRwaOverview } from '../services/rwaIntelligence.js';
import {
  addWatchlistToken,
  ALERT_METRICS,
  createAlertRule,
  deleteAlertRule,
  evaluateActiveAlerts,
  listSavedWalletProfiles,
  listWatchlistWithLiveData,
  markNotificationsRead,
  removeWatchlistToken,
  upsertWalletLabel,
} from '../services/watchlistAlerts.js';
import { generateMarketBriefing, listStoredBriefings } from '../services/briefings.js';
import { getWorkerStatus, runPeriodicCheck, runScheduledEdition } from '../workers/scheduler.js';

export const apiRouter = Router();

const heavyLimiter = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many analytical requests. Please wait a moment.' } },
});

const agentLimiter = rateLimit({
  windowMs: 60_000,
  limit: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'AI Agent rate limit reached. Please wait a minute.' } },
});

// ---- 1. System & Connectivity Status ---------------------------------------
apiRouter.get('/system/status', async (_req, res, next) => {
  try {
    const dbHealth = await checkDatabaseHealth();
    let apiUsage: unknown = null;
    if (config.coingeckoConfigured) {
      const usage = await coingeckoService.getApiUsage().catch(() => null);
      if (usage) {
        apiUsage = {
          plan: usage.data.plan,
          rateLimitPerMinute: usage.data.rate_limit_request_per_minute,
          monthlyCreditsRemaining: usage.data.current_remaining_monthly_calls,
          monthlyCreditsTotal: usage.data.monthly_call_credit,
          fetchedAt: usage.fetchedAt,
        };
      }
    }

    res.json({
      ...describeConfig(),
      database: dbHealth,
      websocket: liveStream.status(),
      workers: getWorkerStatus(),
      coingeckoTelemetry: {
        ...getClientStats(),
        apiUsage,
        endpointHealth: getEndpointHealth(),
      },
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// ---- 2. Market Overview (Global, Fear & Greed, Trending Solana, News) ------
apiRouter.get('/market/overview', async (_req, res, next) => {
  try {
    if (!config.coingeckoConfigured) {
      throw notConfigured('CoinGecko Analyst API', ['COINGECKO_API_KEY']);
    }

    const [globalRes, fgChartSettled, trendingSettled, newsSettled, insightsSettled] = await Promise.all([
      coingeckoService.getGlobalMarket(),
      coingeckoService.getFearAndGreedChart('30').catch(() => null),
      coingeckoService.getTrendingPools('24h').catch(() => null),
      coingeckoService.getNews({ perPage: 8 }).catch(() => null),
      coingeckoService.getInsights({ perPage: 6 }).catch(() => null),
    ]);

    const g = globalRes.data.data;
    const includedMap = new Map<string, Record<string, unknown>>();
    for (const inc of trendingSettled?.data?.included ?? []) {
      includedMap.set(inc.id, inc.attributes);
    }

    res.json({
      fetchedAt: globalRes.fetchedAt,
      global: {
        activeCryptocurrencies: g.active_cryptocurrencies,
        markets: g.markets,
        totalMarketCapUsd: g.total_market_cap.usd ?? null,
        totalVolume24hUsd: g.total_volume.usd ?? null,
        marketCapChange24hPct: g.market_cap_change_percentage_24h_usd,
        volumeChange24hPct: g.volume_change_percentage_24h_usd ?? null,
        btcDominancePct: g.market_cap_percentage.btc ?? null,
        ethDominancePct: g.market_cap_percentage.eth ?? null,
        solDominancePct: g.market_cap_percentage.sol ?? null,
        fearAndGreed: g.fear_and_greed_index ?? null,
      },
      fearAndGreedHistory: (fgChartSettled?.data?.fear_and_greed ?? []).map(([tsMs, value, sentiment]) => ({
        timestamp: new Date(tsMs).toISOString(),
        value,
        sentiment,
      })),
      trendingSolanaPools: (trendingSettled?.data?.data ?? []).slice(0, 10).map((p) => {
        const baseRef = p.relationships?.base_token?.data?.id ?? '';
        const baseAttrs = includedMap.get(baseRef);
        return {
          poolAddress: p.attributes.address,
          name: p.attributes.name,
          dex: p.relationships?.dex?.data?.id ?? 'solana-dex',
          baseTokenAddress: String(baseAttrs?.address ?? baseRef.replace(/^solana_/, '')),
          baseTokenSymbol: String(baseAttrs?.symbol ?? p.attributes.name.split('/')[0]?.trim() ?? ''),
          baseTokenImageUrl: (baseAttrs?.image_url as string | undefined) ?? null,
          priceUsd: toNum(p.attributes.base_token_price_usd),
          priceChange24hPct: toNum(p.attributes.price_change_percentage?.h24),
          volume24hUsd: toNum(p.attributes.volume_usd?.h24),
          reserveUsd: toNum(p.attributes.reserve_in_usd),
          buys24h: p.attributes.transactions?.h24?.buys ?? null,
          sells24h: p.attributes.transactions?.h24?.sells ?? null,
        };
      }),
      news: (Array.isArray(newsSettled?.data) ? newsSettled.data : []).map((n) => ({
        title: n.title,
        url: n.url,
        sourceName: n.source_name ?? null,
        postedAt: n.posted_at,
        relatedCoinIds: n.related_coin_ids ?? [],
      })),
      insights: (Array.isArray(insightsSettled?.data) ? insightsSettled.data : []).map((i) => ({
        title: i.title,
        description: i.description,
        postedAt: i.posted_at,
        relatedCoinIds: i.related_coin_ids ?? [],
      })),
    });
  } catch (err) {
    next(err);
  }
});

// ---- 3. Solana Wallet Intelligence & Custom Labels -------------------------
apiRouter.get('/wallets/saved', async (req, res, next) => {
  try {
    const profiles = await listSavedWalletProfiles(req.workspaceId);
    res.json({ profiles });
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/wallets/validate', (req, res) => {
  const raw = String(req.body?.address ?? '');
  const parsed = solanaAddress.safeParse(raw);
  if (!parsed.success) {
    res.status(400).json({
      valid: false,
      message: parsed.error.issues[0]?.message ?? 'Invalid Solana wallet address.',
    });
    return;
  }
  res.json({ valid: true, address: parsed.data });
});

apiRouter.get('/wallets/:address/intelligence', heavyLimiter, async (req, res, next) => {
  try {
    const addrParsed = solanaAddress.safeParse(req.params.address);
    if (!addrParsed.success) {
      throw new AppError('VALIDATION_ERROR', addrParsed.error.issues[0]?.message ?? 'Invalid Solana address.', 400);
    }
    if (!config.coingeckoConfigured) {
      throw notConfigured('CoinGecko Analyst API', ['COINGECKO_API_KEY']);
    }
    const report = await analyzeSolanaWallet(addrParsed.data, { workspaceId: req.workspaceId });
    res.json(report);
    // A serverless function is frozen once it responds, so background warming cannot finish there.
    if (config.serverless) return;
    // After responding: warm the holdings a visitor is most likely to open next. Skips tokens
    // with no pool data (their page has little to show) and suspected impostors.
    warmHoldingIntelligence(
      report.holdings
        .filter((h) => (h.paperValueUsd ?? 0) > 0 && !h.impostor && h.liquidation.methodology !== 'insufficient_liquidity_data')
        .map((h) => h.lookupMint),
    );
  } catch (err) {
    next(err);
  }
});

const LabelBodySchema = z.object({
  label: z.string().trim().min(1).max(64),
  notes: z.string().trim().max(280).optional(),
});

apiRouter.put('/wallets/:address/label', async (req, res, next) => {
  try {
    const addrParsed = solanaAddress.safeParse(req.params.address);
    if (!addrParsed.success) {
      throw new AppError('VALIDATION_ERROR', addrParsed.error.issues[0]?.message ?? 'Invalid Solana address.', 400);
    }
    const body = LabelBodySchema.parse(req.body);
    const saved = await upsertWalletLabel(req.workspaceId, addrParsed.data, body.label, body.notes);
    res.json({ profile: saved });
  } catch (err) {
    next(err);
  }
});

// ---- 4. Token Search & Holding Intelligence --------------------------------
apiRouter.get('/tokens/search', async (req, res, next) => {
  try {
    if (!config.coingeckoConfigured) {
      throw notConfigured('CoinGecko Analyst API', ['COINGECKO_API_KEY']);
    }
    const q = String(req.query.q ?? '').trim();
    if (!q || q.length > 80) {
      throw new AppError('VALIDATION_ERROR', 'Search query must be 1–80 characters.', 400);
    }
    const searchRes = await coingeckoService.searchPools(q);
    const incMap = new Map<string, Record<string, unknown>>();
    for (const inc of searchRes.data.included ?? []) incMap.set(inc.id, inc.attributes);

    const seenMints = new Set<string>();
    const results: Array<{
      tokenAddress: string;
      symbol: string;
      name: string;
      imageUrl: string | null;
      priceUsd: number | null;
      reserveUsd: number | null;
      volume24hUsd: number | null;
      poolName: string;
    }> = [];

    for (const p of searchRes.data.data) {
      const baseRef = p.relationships?.base_token?.data?.id ?? '';
      const mint = baseRef.replace(/^solana_/, '');
      if (!mint || seenMints.has(mint)) continue;
      seenMints.add(mint);
      const tAttrs = incMap.get(baseRef);
      results.push({
        tokenAddress: mint,
        symbol: String(tAttrs?.symbol ?? p.attributes.name.split('/')[0]?.trim() ?? 'TOKEN'),
        name: String(tAttrs?.name ?? p.attributes.name),
        imageUrl: (tAttrs?.image_url as string | undefined) ?? null,
        priceUsd: toNum(p.attributes.base_token_price_usd),
        reserveUsd: toNum(p.attributes.reserve_in_usd),
        volume24hUsd: toNum(p.attributes.volume_usd?.h24),
        poolName: p.attributes.name,
      });
      if (results.length >= 12) break;
    }

    res.json({ fetchedAt: searchRes.fetchedAt, results });
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/tokens/:address/intelligence', heavyLimiter, async (req, res, next) => {
  try {
    const addrParsed = solanaAddress.safeParse(req.params.address);
    if (!addrParsed.success) {
      throw new AppError('VALIDATION_ERROR', addrParsed.error.issues[0]?.message ?? 'Invalid Solana token mint.', 400);
    }
    if (!config.coingeckoConfigured) {
      throw notConfigured('CoinGecko Analyst API', ['COINGECKO_API_KEY']);
    }
    const report = await getHoldingIntelligence(addrParsed.data);
    res.json(report);
  } catch (err) {
    next(err);
  }
});

// ---- 5. Evidence-Locked AI Research Agent ----------------------------------
apiRouter.get('/agent/suggestions', (_req, res) => {
  res.json({ suggestions: SUGGESTED_AGENT_QUESTIONS });
});

const AgentBodySchema = z.object({
  question: z.string().trim().min(1).max(1000),
  walletAddress: z.string().trim().optional(),
  tokenAddress: z.string().trim().optional(),
});

apiRouter.post('/agent/query', agentLimiter, async (req, res, next) => {
  try {
    const body = AgentBodySchema.parse(req.body);
    const result = await runIntelligenceAgent({
      question: body.question,
      walletAddress: body.walletAddress || undefined,
      tokenAddress: body.tokenAddress || undefined,
      workspaceId: req.workspaceId,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// ---- 6. RWA Intelligence ---------------------------------------------------
apiRouter.get('/rwa/overview', async (_req, res, next) => {
  try {
    if (!config.coingeckoConfigured) {
      throw notConfigured('CoinGecko Analyst API', ['COINGECKO_API_KEY']);
    }
    const payload = await getRwaOverview();
    res.json(payload);
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/rwa/assets/:id', async (req, res, next) => {
  try {
    if (!config.coingeckoConfigured) {
      throw notConfigured('CoinGecko Analyst API', ['COINGECKO_API_KEY']);
    }
    const id = coinId.parse(req.params.id);
    const days = typeof req.query.days === 'string' ? req.query.days : '30';
    const detail = await getRwaAssetDetail(id, days);
    res.json(detail);
  } catch (err) {
    next(err);
  }
});

apiRouter.get('/rwa/issuers/:id', async (req, res, next) => {
  try {
    if (!config.coingeckoConfigured) {
      throw notConfigured('CoinGecko Analyst API', ['COINGECKO_API_KEY']);
    }
    const id = coinId.parse(req.params.id);
    const detail = await getRwaIssuerDetail(id);
    res.json(detail);
  } catch (err) {
    next(err);
  }
});

// ---- 7. Watchlist & Alerts (PostgreSQL-backed) -----------------------------
apiRouter.get('/watchlist', async (req, res, next) => {
  try {
    const payload = await listWatchlistWithLiveData(req.workspaceId);
    res.json(payload);
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/watchlist', async (req, res, next) => {
  try {
    const mint = solanaAddress.parse(req.body?.tokenAddress);
    const item = await addWatchlistToken(req.workspaceId, mint);
    res.status(201).json({ item });
  } catch (err) {
    next(err);
  }
});

apiRouter.delete('/watchlist/:id', async (req, res, next) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    await removeWatchlistToken(req.workspaceId, id);
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

const AlertRuleBodySchema = z.object({
  tokenAddress: solanaAddress,
  symbol: z.string().trim().max(24).optional(),
  metric: z.enum(ALERT_METRICS),
  threshold: z.coerce.number().finite(),
  cooldownMinutes: z.coerce.number().int().min(5).max(1440).optional(),
});

apiRouter.post('/alerts/rules', async (req, res, next) => {
  try {
    const body = AlertRuleBodySchema.parse(req.body);
    const rule = await createAlertRule(req.workspaceId, body);
    res.status(201).json({ rule });
  } catch (err) {
    next(err);
  }
});

apiRouter.delete('/alerts/rules/:id', async (req, res, next) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    await deleteAlertRule(req.workspaceId, id);
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/alerts/check', heavyLimiter, async (req, res, next) => {
  try {
    const result = await evaluateActiveAlerts(req.workspaceId);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

apiRouter.post('/alerts/notifications/read', async (req, res, next) => {
  try {
    await markNotificationsRead(req.workspaceId);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---- 8. Morning & Evening Briefings ----------------------------------------
apiRouter.get('/briefings', async (req, res, next) => {
  try {
    const stored = await listStoredBriefings(req.workspaceId);
    res.json(stored);
  } catch (err) {
    next(err);
  }
});

const GenerateBriefBody = z.object({
  edition: z.enum(['morning', 'evening', 'on_demand']).default('on_demand'),
  walletAddress: z.string().trim().optional(),
});

apiRouter.post('/briefings/generate', heavyLimiter, async (req, res, next) => {
  try {
    const body = GenerateBriefBody.parse(req.body ?? {});
    const brief = await generateMarketBriefing({
      edition: body.edition,
      workspaceId: req.workspaceId,
      walletAddress: body.walletAddress || undefined,
    });
    res.status(201).json({ briefing: brief });
  } catch (err) {
    next(err);
  }
});

// ---- 9. Scheduled jobs over HTTP (Vercel Cron) ------------------------------
function isCronRequest(header: string | undefined): boolean {
  if (!config.CRON_SECRET || !header) return false;
  const given = crypto.createHash('sha256').update(header).digest();
  const expected = crypto.createHash('sha256').update(`Bearer ${config.CRON_SECRET}`).digest();
  return crypto.timingSafeEqual(given, expected);
}

apiRouter.get('/cron/:edition', async (req, res, next) => {
  try {
    if (!isCronRequest(req.header('authorization'))) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Not authorized.' } });
      return;
    }
    const edition = z.enum(['morning', 'evening']).parse(req.params.edition);
    const [briefing, alerts] = await Promise.all([runScheduledEdition(edition), runPeriodicCheck()]);
    res.status(briefing && alerts ? 200 : 500).json({ edition, briefing, alerts });
  } catch (err) {
    next(err);
  }
});

// ---- 10. Optional Live Price Tick SSE Stream --------------------------------
apiRouter.get('/stream/prices', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  res.write(`event: status\ndata: ${JSON.stringify(liveStream.status())}\n\n`);
  // The upstream WebSocket needs a long-running process, so there are no ticks to wait for here.
  if (config.serverless) {
    res.end();
    return;
  }

  const onTick = (tick: unknown) => {
    res.write(`event: tick\ndata: ${JSON.stringify(tick)}\n\n`);
  };
  liveStream.on('tick', onTick);

  const heartbeat = setInterval(() => {
    res.write(`: ping ${Date.now()}\n\n`);
  }, 20_000);

  req.on('close', () => {
    clearInterval(heartbeat);
    liveStream.off('tick', onTick);
  });
});
