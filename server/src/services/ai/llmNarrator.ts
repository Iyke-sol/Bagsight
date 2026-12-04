import { config } from '../../config/env.js';
import { logger, scrubSecrets } from '../../lib/logger.js';
import type { CitedStatement, EvidencePacket } from '../evidence.js';

/**
 * Server-side OpenAI-compatible chat completion helper used ONLY for narrating
 * verified `EvidencePacket` payloads. Secrets never leave the backend.
 */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
    extra_content?: unknown;
  }>;
  tool_call_id?: string;
  extra_content?: unknown;
}

export interface ToolSpec {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface LlmChoiceMessage {
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
    extra_content?: unknown;
  }>;
  extra_content?: unknown;
}

/** An endpoint that returned 429/5xx or timed out is skipped for this long. */
const ENDPOINT_COOLDOWN_MS = 5 * 60_000;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const cooldownUntil = new Map<string, number>();
/**
 * HTTP 429 (rate limit / quota exhausted) is not fixed by retrying a second later. After one,
 * skip that endpoint for a minute even when it is the only one, so pages fall back to the cited
 * deterministic text immediately instead of spending seconds on doomed retries.
 */
const RATE_LIMIT_BACKOFF_MS = 60_000;
const rateLimitedUntil = new Map<string, number>();
let lastModelUsed: string | null = null;

/** "provider/model" label of the endpoint behind the most recent successful completion. */
export function getLastLlmModelUsed(): string | null {
  return lastModelUsed;
}

/** Test hook: forget cooldowns between test cases. */
export function resetLlmFailoverState(): void {
  cooldownUntil.clear();
  rateLimitedUntil.clear();
  lastModelUsed = null;
}

/** Gemini adds `extra_content` (thought signatures) that other OpenAI-compatible APIs reject. */
function messagesForProvider(messages: ChatMessage[], provider: string): ChatMessage[] {
  if (provider === 'gemini') return messages;
  return messages.map(({ extra_content: _drop, ...m }) => ({
    ...m,
    ...(m.tool_calls ? { tool_calls: m.tool_calls.map(({ extra_content: _x, ...tc }) => tc) } : {}),
  }));
}

/**
 * Calls the configured failover chain in order (primary model, same-provider fallback model,
 * backup provider). Endpoints in cooldown are skipped unless every endpoint is cooling down.
 * With a single endpoint, it is retried with a short backoff instead.
 */
export async function callChatCompletion(opts: {
  messages: ChatMessage[];
  tools?: ToolSpec[];
  temperature?: number;
  timeoutMs?: number;
}): Promise<LlmChoiceMessage> {
  const chain = config.llmEndpoints;
  if (!config.llmConfigured || chain.length === 0) {
    throw new Error('LLM integration is not configured.');
  }

  const now = Date.now();
  if (chain.every((e) => (rateLimitedUntil.get(e.label) ?? 0) > now)) {
    throw new Error('LLM provider returned HTTP 429 (rate limit or quota reached); pausing AI calls for a minute.');
  }
  const available = chain.filter(
    (e) => (cooldownUntil.get(e.label) ?? 0) <= now && (rateLimitedUntil.get(e.label) ?? 0) <= now,
  );
  const plan: Array<{ endpoint: (typeof chain)[number]; delayBeforeMs: number }> =
    chain.length === 1
      ? [0, 700, 1800].map((d) => ({ endpoint: chain[0]!, delayBeforeMs: d }))
      : (available.length > 0 ? available : chain).map((endpoint) => ({ endpoint, delayBeforeMs: 0 }));

  let lastError = 'LLM provider unavailable after retries.';
  for (let attempt = 0; attempt < plan.length; attempt++) {
    const { endpoint, delayBeforeMs } = plan[attempt]!;
    if (delayBeforeMs > 0) await new Promise((r) => setTimeout(r, delayBeforeMs));

    const body: Record<string, unknown> = {
      model: endpoint.model,
      messages: messagesForProvider(opts.messages, endpoint.provider),
      temperature: opts.temperature ?? 0.1,
    };
    if (opts.tools && opts.tools.length > 0) {
      body.tools = opts.tools;
      body.tool_choice = 'auto';
    }

    // Each attempt gets its own timeout, so one slow or overloaded endpoint cannot starve the next.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 25_000);
    let res: Response;
    let text: string;
    try {
      res = await fetch(`${endpoint.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${endpoint.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      text = await res.text();
    } catch (err) {
      lastError =
        err instanceof Error && err.name === 'AbortError'
          ? `LLM request to ${endpoint.label} timed out.`
          : `LLM request to ${endpoint.label} failed.`;
      logger.warn({ endpoint: endpoint.label, attempt: attempt + 1 }, lastError);
      cooldownUntil.set(endpoint.label, Date.now() + ENDPOINT_COOLDOWN_MS);
      continue;
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      logger.warn(
        { status: res.status, endpoint: endpoint.label, attempt: attempt + 1, snippet: scrubSecrets(text).slice(0, 200) },
        'LLM provider returned error',
      );
      lastError = `LLM provider returned HTTP ${res.status} for ${endpoint.label}.`;
      if (res.status === 429) {
        rateLimitedUntil.set(endpoint.label, Date.now() + RATE_LIMIT_BACKOFF_MS);
        cooldownUntil.set(endpoint.label, Date.now() + ENDPOINT_COOLDOWN_MS);
        if (chain.length === 1) break; // retrying the same endpoint seconds later cannot help
        continue;
      }
      if (RETRYABLE_STATUS.has(res.status)) {
        cooldownUntil.set(endpoint.label, Date.now() + ENDPOINT_COOLDOWN_MS);
        continue;
      }
      // Non-retryable on this endpoint (bad model name, auth, rejected payload): still try the next one.
      if (chain.length > 1) continue;
      throw new Error(lastError);
    }

    let msg: LlmChoiceMessage | undefined;
    try {
      const parsed = JSON.parse(text) as { choices?: Array<{ message?: LlmChoiceMessage }> };
      msg = parsed.choices?.[0]?.message;
    } catch {
      msg = undefined;
    }
    if (!msg) {
      lastError = `LLM provider returned an empty response from ${endpoint.label}.`;
      continue;
    }
    cooldownUntil.delete(endpoint.label);
    lastModelUsed = endpoint.label;
    return msg;
  }
  throw new Error(lastError);
}

export async function narrateTokenMoveWithLlm(
  symbol: string,
  packet: EvidencePacket,
): Promise<{ headline: string; statements: CitedStatement[] } | null> {
  if (!config.llmConfigured) return null;

  const prompt = [
    `Generate a concise institutional "Why did ${symbol} move?" synthesis strictly from the EvidencePacket JSON below.`,
    'Rules:',
    '1. Return ONLY valid JSON matching: {"headline": string, "statements": [{"category": string, "text": string, "evidenceIds": [string]}]}.',
    '2. Every statement MUST cite 1-3 exact `id` values from the packet in both `evidenceIds` AND inline as `[EV-...]`.',
    '3. NEVER invent prices, volumes, causes, or events outside the packet.',
    '4. NEVER claim causation ("caused by", "drove"); use correlation-safe phrasing ("coincided with", "may be associated with", "available evidence suggests").',
    '5. Do not give investment advice.',
    '',
    `EvidencePacket:\n${JSON.stringify(packet.items, null, 2)}`,
  ].join('\n');

  const msg = await callChatCompletion({
    messages: [
      { role: 'system', content: 'You are an evidence-locked quantitative crypto research analyst. Output raw JSON only.' },
      { role: 'user', content: prompt },
    ],
    temperature: 0.1,
    timeoutMs: 18_000,
  });

  const content = (msg.content ?? '').trim().replace(/^```json\s*/i, '').replace(/```$/, '').trim();
  const parsed = JSON.parse(content) as { headline?: string; statements?: CitedStatement[] };
  if (!Array.isArray(parsed.statements)) return null;
  return {
    headline: typeof parsed.headline === 'string' ? parsed.headline : `${symbol}: Evidence-backed movement summary`,
    statements: parsed.statements,
  };
}
