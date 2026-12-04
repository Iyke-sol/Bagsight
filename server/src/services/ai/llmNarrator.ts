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

export async function callChatCompletion(opts: {
  messages: ChatMessage[];
  tools?: ToolSpec[];
  temperature?: number;
  timeoutMs?: number;
}): Promise<LlmChoiceMessage> {
  if (!config.llmConfigured || !config.llmBaseUrl || !config.LLM_API_KEY || !config.LLM_MODEL) {
    throw new Error('LLM integration is not configured.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 25_000);

  try {
    const body: Record<string, unknown> = {
      model: config.LLM_MODEL,
      messages: opts.messages,
      temperature: opts.temperature ?? 0.1,
    };
    if (opts.tools && opts.tools.length > 0) {
      body.tools = opts.tools;
      body.tool_choice = 'auto';
    }

    const res = await fetch(`${config.llmBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.LLM_API_KEY}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const text = await res.text();
    if (!res.ok) {
      logger.warn({ status: res.status, snippet: scrubSecrets(text).slice(0, 200) }, 'LLM provider returned error');
      throw new Error(`LLM provider returned HTTP ${res.status}.`);
    }

    const parsed = JSON.parse(text) as {
      choices?: Array<{ message?: LlmChoiceMessage }>;
    };
    const msg = parsed.choices?.[0]?.message;
    if (!msg) throw new Error('LLM provider returned an empty response.');
    return msg;
  } finally {
    clearTimeout(timer);
  }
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
