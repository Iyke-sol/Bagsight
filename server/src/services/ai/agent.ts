import crypto from 'node:crypto';
import { config } from '../../config/env.js';
import { isValidSolanaAddress } from '../../lib/validation.js';
import { AppError, notConfigured } from '../../lib/errors.js';
import { analyzeSolanaWallet } from '../walletIntelligence.js';
import { getHoldingIntelligence } from '../holdingIntelligence.js';
import { coingeckoService } from '../coingecko/client.js';
import { toNum } from '../coingecko/types.js';
import {
  validateCitedProse,
  type CitedStatement,
  type EvidenceItem,
  type EvidencePacket,
} from '../evidence.js';
import { callChatCompletion, getLastLlmModelUsed, type ChatMessage, type ToolSpec } from './llmNarrator.js';

/**
 * Bagsight — Evidence-Locked AI Research Agent
 *
 * Architecture:
 *  1. Operates ONLY through a fixed registry of read-only server data tools.
 *  2. Every tool call appends verifiable `EvidenceItem` records (`EV-AG-*`) to the
 *     request's `EvidencePacket`.
 *  3. The LLM is forbidden from asserting facts outside `EvidencePacket`, and every
 *     output passes through `validateCitedProse` which strips hallucinated IDs,
 *     drops uncited claims, and rewrites causal overreach.
 *  4. When `LLM_API_KEY` is not configured, the service explicitly discloses that no
 *     LLM provider is connected and synthesizes a strictly deterministic, cited
 *     research readout from the same verified CoinGecko tools.
 */

export interface AgentQueryInput {
  question: string;
  walletAddress?: string;
  tokenAddress?: string;
  workspaceId?: string;
}

export interface AgentToolCallRecord {
  tool: string;
  args: Record<string, unknown>;
  evidenceAdded: number;
}

export interface AgentResponsePayload {
  mode: 'llm_evidence_locked' | 'deterministic_evidence_fallback';
  llmConfigured: boolean;
  question: string;
  answerMarkdown: string;
  statements: CitedStatement[];
  toolCalls: AgentToolCallRecord[];
  validation: {
    valid: boolean;
    usedEvidenceIds: string[];
    rejectedCitationIds: string[];
    rejectedUncitedCount: number;
    causalRewritesCount: number;
  };
  evidencePacket: EvidencePacket;
  generatedAt: string;
  disclosure: string;
}

const AGENT_TOOLS: ToolSpec[] = [
  {
    type: 'function',
    function: {
      name: 'inspect_wallet_portfolio',
      description:
        'Retrieve real Solana wallet holdings, paper value vs estimated exit value, liquidation gap, liquidity risks, PnL, and behavioural archetype.',
      parameters: {
        type: 'object',
        properties: {
          wallet_address: { type: 'string', description: 'Public Solana base58 wallet address' },
        },
        required: ['wallet_address'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'inspect_holding_intelligence',
      description:
        'Retrieve deep intelligence on a Solana token mint: price changes, buy/sell volume flow, LP add/remove events, GT safety score, mint/freeze authorities, top holders, and CoinGecko news/insights.',
      parameters: {
        type: 'object',
        properties: {
          token_address: { type: 'string', description: 'Solana SPL token mint address' },
        },
        required: ['token_address'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'inspect_global_market_and_news',
      description:
        'Retrieve Crypto Fear & Greed Index, global market cap & 24h volume change, latest CoinGecko news, and Coin Insights.',
      parameters: {
        type: 'object',
        properties: {
          coin_id: { type: 'string', description: 'Optional CoinGecko coin_id filter for news/insights' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'inspect_solana_trending_pools',
      description: 'Retrieve trending Solana DEX pools with 24h volume, reserve depth, and price changes.',
      parameters: {
        type: 'object',
        properties: {
          duration: { type: 'string', enum: ['1h', '6h', '24h'], description: 'Trending window' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'inspect_rwa_markets',
      description: 'Retrieve aggregated on-chain tokenized RWA market metrics (stocks, commodities, ETFs).',
      parameters: {
        type: 'object',
        properties: {
          asset_type: { type: 'string', enum: ['stock', 'commodity', 'etf'] },
        },
      },
    },
  },
];

export const SUGGESTED_AGENT_QUESTIONS: string[] = [
  'What should worry me in this wallet?',
  'Which holding has the highest liquidity risk?',
  'Why did my largest holding move over the last 24 hours?',
  'Which assets in this portfolio are experiencing unusual trading activity?',
  'Explain my portfolio paper value versus realistic exit value.',
  'Summarize current market sentiment, Fear & Greed, and RWA activity.',
];

export async function runIntelligenceAgent(input: AgentQueryInput): Promise<AgentResponsePayload> {
  if (!config.coingeckoConfigured) {
    throw notConfigured('CoinGecko Analyst API', ['COINGECKO_API_KEY']);
  }

  const question = input.question.trim();
  if (!question || question.length > 1000) {
    throw new AppError('VALIDATION_ERROR', 'Question must be between 1 and 1000 characters.', 400);
  }
  if (input.walletAddress && !isValidSolanaAddress(input.walletAddress)) {
    throw new AppError('VALIDATION_ERROR', 'Invalid Solana wallet address supplied to AI Agent.', 400);
  }
  if (input.tokenAddress && !isValidSolanaAddress(input.tokenAddress)) {
    throw new AppError('VALIDATION_ERROR', 'Invalid Solana token mint address supplied to AI Agent.', 400);
  }

  const items: EvidenceItem[] = [];
  const toolCalls: AgentToolCallRecord[] = [];
  let seq = 1;
  const nextId = (prefix: string) => `EV-${prefix}-${seq++}`;

  const pushEvidence = (ev: Omit<EvidenceItem, 'id'>, prefix = 'AG'): EvidenceItem => {
    const item: EvidenceItem = { id: nextId(prefix), ...ev };
    items.push(item);
    return item;
  };

  async function executeTool(name: string, rawArgs: Record<string, unknown>): Promise<unknown> {
    const before = items.length;
    try {
      if (name === 'inspect_wallet_portfolio') {
        const addr = String(rawArgs.wallet_address ?? input.walletAddress ?? '').trim();
        if (!isValidSolanaAddress(addr)) {
          return { error: 'No valid Solana wallet address provided.' };
        }
        const report = await analyzeSolanaWallet(addr, { workspaceId: input.workspaceId });
        for (const ev of report.evidencePacket.items) {
          pushEvidence(
            {
              source: ev.source,
              subject: ev.subject,
              retrievedAt: ev.retrievedAt,
              metric: ev.metric,
              observedValue: ev.observedValue,
              rawValue: ev.rawValue,
              context: ev.context,
              sourceRef: ev.sourceRef,
            },
            'WAL',
          );
        }
        // Highlight riskiest holding explicitly if present
        const riskiest = [...report.holdings]
          .filter((h) => (h.paperValueUsd ?? 0) >= 10)
          .sort((a, b) => (b.liquidation.liquidationGapPct ?? 100) - (a.liquidation.liquidationGapPct ?? 100))[0];
        if (riskiest) {
          pushEvidence(
            {
              source: 'Bagsight Liquidation Risk Ranker',
              subject: `${riskiest.symbol} (${riskiest.address})`,
              retrievedAt: report.fetchedAt,
              metric: 'Highest Liquidation Slippage / Risk Holding',
              observedValue: `${riskiest.symbol}: Paper $${(riskiest.paperValueUsd ?? 0).toFixed(2)} vs Exit ${riskiest.liquidation.estimatedExitValueUsd !== null ? `$${riskiest.liquidation.estimatedExitValueUsd.toFixed(2)} (${(riskiest.liquidation.liquidationGapPct ?? 0).toFixed(2)}% gap)` : 'Insufficient liquidity data'}`,
              rawValue: riskiest.liquidation.liquidationGapPct ?? null,
              context: riskiest.liquidation.explanation,
              sourceRef: `/onchain/networks/solana/tokens/${riskiest.lookupMint}`,
            },
            'RISK',
          );
        }
        toolCalls.push({ tool: name, args: { wallet_address: addr }, evidenceAdded: items.length - before });
        return {
          walletAddress: addr,
          summary: report.summary,
          archetype: { title: report.archetype.title, summary: report.archetype.summary },
          topHoldings: report.holdings.slice(0, 8).map((h) => ({
            symbol: h.symbol,
            tokenAddress: h.lookupMint,
            paperValueUsd: h.paperValueUsd,
            exitValueUsd: h.liquidation.estimatedExitValueUsd,
            gapPct: h.liquidation.liquidationGapPct,
            risk: h.liquidation.riskLevel,
            change24hPct: h.priceChange24hPct,
          })),
          availableEvidenceIds: items.slice(before).map((i) => ({ id: i.id, metric: i.metric, value: i.observedValue })),
        };
      }

      if (name === 'inspect_holding_intelligence') {
        const mint = String(rawArgs.token_address ?? input.tokenAddress ?? '').trim();
        if (!isValidSolanaAddress(mint)) {
          return { error: 'Invalid Solana token mint address.' };
        }
        const detail = await getHoldingIntelligence(mint);
        for (const ev of detail.evidencePacket.items) {
          pushEvidence(
            {
              source: ev.source,
              subject: ev.subject,
              retrievedAt: ev.retrievedAt,
              metric: ev.metric,
              observedValue: ev.observedValue,
              rawValue: ev.rawValue,
              context: ev.context,
              sourceRef: ev.sourceRef,
            },
            'TOK',
          );
        }
        toolCalls.push({ tool: name, args: { token_address: mint }, evidenceAdded: items.length - before });
        return {
          symbol: detail.token.symbol,
          priceUsd: detail.token.priceUsd,
          pricePerformance: detail.pricePerformance,
          orderFlow: detail.orderFlow,
          safety: detail.safety,
          availableEvidenceIds: items.slice(before).map((i) => ({ id: i.id, metric: i.metric, value: i.observedValue })),
        };
      }

      if (name === 'inspect_global_market_and_news') {
        const coinId = typeof rawArgs.coin_id === 'string' && rawArgs.coin_id ? rawArgs.coin_id : undefined;
        const [glob, news, ins] = await Promise.all([
          coingeckoService.getGlobalMarket().catch(() => null),
          coingeckoService.getNews({ coinId, perPage: 5 }).catch(() => null),
          coingeckoService.getInsights({ coinId, perPage: 4 }).catch(() => null),
        ]);
        if (glob) {
          const g = glob.data.data;
          pushEvidence(
            {
              source: 'CoinGecko Pro /global',
              subject: 'global_market',
              retrievedAt: glob.fetchedAt,
              metric: 'Global Crypto Market Cap, Volume & Fear/Greed',
              observedValue: `Total Market Cap $${((g.total_market_cap.usd ?? 0) / 1e12).toFixed(2)}T (${g.market_cap_change_percentage_24h_usd.toFixed(2)}% 24h) | 24h Volume $${((g.total_volume.usd ?? 0) / 1e9).toFixed(2)}B | Fear & Greed: ${g.fear_and_greed_index?.value ?? 'N/A'}/100 (${g.fear_and_greed_index?.sentiment ?? 'N/A'})`,
              rawValue: g.fear_and_greed_index?.value ?? null,
              sourceRef: '/global',
            },
            'MAC',
          );
        }
        for (const n of (news?.data ?? []).slice(0, 3)) {
          pushEvidence(
            {
              source: 'CoinGecko Pro /news',
              subject: coinId ?? 'crypto_market',
              retrievedAt: news!.fetchedAt,
              metric: `News (${n.source_name ?? 'Press'})`,
              observedValue: `"${n.title}" (${n.posted_at})`,
              sourceRef: n.url,
            },
            'NWS',
          );
        }
        for (const it of (ins?.data ?? []).slice(0, 2)) {
          pushEvidence(
            {
              source: 'CoinGecko Pro /insights',
              subject: coinId ?? 'crypto_market',
              retrievedAt: ins!.fetchedAt,
              metric: 'CoinGecko Insight',
              observedValue: `${it.title} — ${it.description}`,
              sourceRef: '/insights',
            },
            'INS',
          );
        }
        toolCalls.push({ tool: name, args: { coin_id: coinId ?? null }, evidenceAdded: items.length - before });
        return {
          availableEvidenceIds: items.slice(before).map((i) => ({ id: i.id, metric: i.metric, value: i.observedValue })),
        };
      }

      if (name === 'inspect_solana_trending_pools') {
        const dur = (['1h', '6h', '24h'].includes(String(rawArgs.duration)) ? rawArgs.duration : '24h') as '1h' | '6h' | '24h';
        const tr = await coingeckoService.getTrendingPools(dur);
        for (const p of tr.data.data.slice(0, 5)) {
          pushEvidence(
            {
              source: 'CoinGecko Pro /onchain/networks/solana/trending_pools',
              subject: p.attributes.name,
              retrievedAt: tr.fetchedAt,
              metric: `Trending Solana Pool (${dur})`,
              observedValue: `${p.attributes.name}: 24h Vol $${(toNum(p.attributes.volume_usd?.h24) ?? 0).toFixed(0)} | Reserve $${(toNum(p.attributes.reserve_in_usd) ?? 0).toFixed(0)} | 24h Change ${p.attributes.price_change_percentage?.h24 ?? '0'}%`,
              sourceRef: `/onchain/networks/solana/pools/${p.attributes.address}`,
            },
            'TRD',
          );
        }
        toolCalls.push({ tool: name, args: { duration: dur }, evidenceAdded: items.length - before });
        return {
          availableEvidenceIds: items.slice(before).map((i) => ({ id: i.id, metric: i.metric, value: i.observedValue })),
        };
      }

      if (name === 'inspect_rwa_markets') {
        const assetType = ['stock', 'commodity', 'etf'].includes(String(rawArgs.asset_type))
          ? (rawArgs.asset_type as 'stock' | 'commodity' | 'etf')
          : undefined;
        const rwa = await coingeckoService.getRwaMarkets({ assetType, perPage: 8 });
        for (const r of rwa.data.slice(0, 5)) {
          const md = r.tokenized_market_data;
          pushEvidence(
            {
              source: 'CoinGecko Pro /rwas/markets',
              subject: `${r.name} (${r.symbol.toUpperCase()})`,
              retrievedAt: rwa.fetchedAt,
              metric: `On-Chain Tokenized RWA (${r.asset_type})`,
              observedValue: `${r.name}: Aggregated tokenized price $${md?.current_price?.toFixed(2) ?? 'N/A'} | Tokenized Mcap $${((md?.market_cap ?? 0) / 1e6).toFixed(2)}M | 24h Change ${md?.price_change_percentage_24h?.toFixed(2) ?? 'N/A'}%`,
              context: 'Aggregated on-chain tokenized market price (not traditional exchange spot).',
              sourceRef: `/rwas/${r.id}`,
            },
            'RWA',
          );
        }
        toolCalls.push({ tool: name, args: { asset_type: assetType ?? 'all' }, evidenceAdded: items.length - before });
        return {
          availableEvidenceIds: items.slice(before).map((i) => ({ id: i.id, metric: i.metric, value: i.observedValue })),
        };
      }

      return { error: `Unknown tool ${name}` };
    } catch (err) {
      return { error: (err as Error).message };
    }
  }

  // Deterministic pre-routing when no LLM is configured OR to seed context
  const runDeterministicToolsForQuestion = async () => {
    const qLower = question.toLowerCase();
    if (input.walletAddress) {
      await executeTool('inspect_wallet_portfolio', { wallet_address: input.walletAddress });
      // If asking about largest holding / decline / why moved / safety / withdrawals, inspect top holding too
      if (/largest|declin|move|why|worry|risk|withdraw|liquidit|unusual|saf/i.test(qLower)) {
        const walReport = await analyzeSolanaWallet(input.walletAddress, { workspaceId: input.workspaceId }).catch(() => null);
        const topHolding = walReport?.holdings[0];
        if (topHolding) {
          await executeTool('inspect_holding_intelligence', { token_address: topHolding.lookupMint });
        }
      }
    }
    if (input.tokenAddress) {
      await executeTool('inspect_holding_intelligence', { token_address: input.tokenAddress });
    }
    if (/rwa|stock|commodit|gold|etf/i.test(qLower)) {
      await executeTool('inspect_rwa_markets', {});
    }
    if (/market|sentiment|fear|greed|news|macro/i.test(qLower) || items.length === 0) {
      await executeTool('inspect_global_market_and_news', {});
    }
    if (/unusual|trending|activity/i.test(qLower) && !input.walletAddress) {
      await executeTool('inspect_solana_trending_pools', { duration: '24h' });
    }
  };

  let mode: AgentResponsePayload['mode'] = 'deterministic_evidence_fallback';
  let llmFallbackNote: string | null = null;
  let finalMarkdown = '';
  let finalStatements: CitedStatement[] = [];
  let validationSummary: AgentResponsePayload['validation'] = {
    valid: false,
    usedEvidenceIds: [],
    rejectedCitationIds: [],
    rejectedUncitedCount: 0,
    causalRewritesCount: 0,
  };

  if (config.llmConfigured) {
    const systemPrompt = [
      'You are Bagsight, an institutional Solana portfolio & liquidity research assistant.',
      'STRICT OPERATING RULES:',
      '1. Always call the provided data tools BEFORE answering. Never rely on prior knowledge for balances, prices, liquidity, safety, or news.',
      `2. Context provided by UI: wallet_address=${input.walletAddress ?? 'none'}, token_address=${input.tokenAddress ?? 'none'}.`,
      '3. Every factual sentence or bullet MUST include at least one exact bracketed citation ID from tool results, e.g. `[EV-WAL-1]` or `[EV-TOK-2]`.',
      '4. Any sentence without a valid `[EV-...]` citation will be rejected by the citation validator.',
      '5. Never claim causation unless established; use "coincided with", "may be associated with", or "available evidence suggests".',
      '6. Never provide personalized investment advice or trade execution instructions.',
      '7. If retrieved evidence is insufficient to answer part of the question, state explicitly: "Insufficient evidence in retrieved CoinGecko data to verify this."',
    ].join('\n');

    const messages: ChatMessage[] = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: question },
    ];

    try {
      for (let step = 0; step < 4; step++) {
        const reply = await callChatCompletion({ messages, tools: AGENT_TOOLS, temperature: 0.1 });
        if (reply.tool_calls && reply.tool_calls.length > 0) {
          messages.push({
            ...reply,
            role: 'assistant',
            content: reply.content ?? '',
            tool_calls: reply.tool_calls,
          });
          for (const tc of reply.tool_calls) {
            let parsedArgs: Record<string, unknown> = {};
            try {
              parsedArgs = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
            } catch {
              parsedArgs = {};
            }
            const result = await executeTool(tc.function.name, parsedArgs);
            messages.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: JSON.stringify(result),
            });
          }
          continue;
        }

        // If the LLM skipped tool calls altogether, run deterministic tools and ask it once more to narrate strictly over the packet
        if (items.length === 0) {
          await runDeterministicToolsForQuestion();
          messages.push({
            role: 'user',
            content: `Retrieved EvidencePacket:\n${JSON.stringify(items, null, 2)}\n\nAnswer the question strictly citing [EV-...] IDs from above.`,
          });
          const grounded = await callChatCompletion({ messages, temperature: 0.1 });
          reply.content = grounded.content;
        }

        const packet: EvidencePacket = {
          packetId: `pkt-ag-${crypto.randomUUID().slice(0, 8)}`,
          subjectType: 'agent',
          subjectId: input.walletAddress ?? input.tokenAddress ?? 'market',
          generatedAt: new Date().toISOString(),
          items,
        };

        const check = validateCitedProse(reply.content ?? '', packet);
        if (check.acceptedStatements.length > 0) {
          mode = 'llm_evidence_locked';
          finalMarkdown = check.cleanedText;
          finalStatements = check.acceptedStatements;
          validationSummary = {
            valid: check.valid,
            usedEvidenceIds: check.usedEvidenceIds,
            rejectedCitationIds: check.rejectedCitationIds,
            rejectedUncitedCount: check.rejectedUncitedStatements.length,
            causalRewritesCount: check.causalRewritesCount,
          };
        }
        break;
      }
    } catch (err) {
      // Surface redacted provider error reason (e.g. HTTP 404 when model ID is mistyped) while falling back cleanly
      llmFallbackNote = (err as Error)?.message ?? 'LLM request failed';
    }
  }

  // Deterministic cited fallback if LLM is unconfigured or returned zero valid cited claims
  if (finalStatements.length === 0) {
    if (items.length === 0) {
      await runDeterministicToolsForQuestion();
    }
    const packet: EvidencePacket = {
      packetId: `pkt-ag-${crypto.randomUUID().slice(0, 8)}`,
      subjectType: 'agent',
      subjectId: input.walletAddress ?? input.tokenAddress ?? 'market',
      generatedAt: new Date().toISOString(),
      items,
    };

    if (items.length === 0) {
      finalMarkdown =
        'Insufficient evidence in retrieved CoinGecko data to answer this query. Paste or select a valid Solana wallet address or token mint to inspect wallet-specific intelligence.';
    } else {
      const synthesized = items.slice(0, 7).map((ev) => ({
        text: `**${ev.metric}** (${ev.subject}): ${ev.observedValue}${ev.context ? ` — ${ev.context}` : ''} [${ev.id}].`,
        evidenceIds: [ev.id],
      }));
      const check = validateCitedProse(synthesized.map((s) => s.text).join('\n\n'), packet);
      finalStatements = check.acceptedStatements;
      finalMarkdown = check.cleanedText;
      validationSummary = {
        valid: check.valid,
        usedEvidenceIds: check.usedEvidenceIds,
        rejectedCitationIds: check.rejectedCitationIds,
        rejectedUncitedCount: check.rejectedUncitedStatements.length,
        causalRewritesCount: check.causalRewritesCount,
      };
    }
  }

  const evidencePacket: EvidencePacket = {
    packetId: `pkt-ag-${crypto.randomUUID().slice(0, 8)}`,
    subjectType: 'agent',
    subjectId: input.walletAddress ?? input.tokenAddress ?? 'market',
    generatedAt: new Date().toISOString(),
    items,
  };

  return {
    mode,
    llmConfigured: config.llmConfigured,
    question,
    answerMarkdown: finalMarkdown,
    statements: finalStatements,
    toolCalls,
    validation: validationSummary,
    evidencePacket,
    generatedAt: evidencePacket.generatedAt,
    disclosure: config.llmConfigured
      ? llmFallbackNote
        ? `AI narration unavailable right now (${llmFallbackNote}). Showing the deterministic, citation-verified CoinGecko tool findings instead.`
        : `Narrated by ${getLastLlmModelUsed() ?? config.LLM_MODEL}. Every factual statement is validated against retrieved CoinGecko evidence IDs. Informational analysis only — not financial advice.`
      : 'LLM provider credentials (LLM_PROVIDER / LLM_API_KEY / LLM_MODEL) are not configured on the server; displaying deterministic, citation-verified CoinGecko tool findings instead.',
  };
}
