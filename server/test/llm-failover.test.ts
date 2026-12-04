import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * LLM failover chain: primary model -> same-provider fallback model -> backup provider.
 * `fetch` is stubbed, so no real provider is called and no real keys are used.
 */

const ENV = {
  LLM_PROVIDER: 'gemini',
  LLM_API_KEY: 'test-primary-key',
  LLM_MODEL: 'primary-model',
  LLM_FALLBACK_MODEL: 'fallback-model',
  LLM_BACKUP_PROVIDER: 'groq',
  LLM_BACKUP_API_KEY: 'test-backup-key',
  LLM_BACKUP_MODEL: 'backup-model',
};

type Call = { url: string; model: string; auth: string; body: Record<string, unknown> };

function okResponse(content: string) {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
}
function overloaded() {
  return new Response(JSON.stringify({ error: { code: 503, message: 'high demand' } }), { status: 503 });
}

async function loadNarrator() {
  vi.resetModules();
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  const mod = await import('../src/services/ai/llmNarrator.js');
  mod.resetLlmFailoverState();
  return mod;
}

describe('LLM failover chain', () => {
  let calls: Call[];

  beforeEach(() => {
    calls = [];
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  function stubFetch(responder: (model: string) => Response) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        const model = String(body.model);
        calls.push({ url, model, auth: String((init.headers as Record<string, string>).authorization), body });
        return responder(model);
      }),
    );
  }

  it('falls through primary and fallback to the backup provider, with the right key and URL', async () => {
    const { callChatCompletion, getLastLlmModelUsed } = await loadNarrator();
    stubFetch((model) => (model === 'backup-model' ? okResponse('from backup') : overloaded()));

    const msg = await callChatCompletion({ messages: [{ role: 'user', content: 'hi' }] });

    expect(msg.content).toBe('from backup');
    expect(calls.map((c) => c.model)).toEqual(['primary-model', 'fallback-model', 'backup-model']);
    expect(calls[2]!.url).toContain('api.groq.com');
    expect(calls[2]!.auth).toBe('Bearer test-backup-key');
    expect(calls[0]!.auth).toBe('Bearer test-primary-key');
    expect(getLastLlmModelUsed()).toBe('groq/backup-model');
  });

  it('skips endpoints that recently failed', async () => {
    const { callChatCompletion } = await loadNarrator();
    stubFetch((model) => (model === 'backup-model' ? okResponse('ok') : overloaded()));
    await callChatCompletion({ messages: [{ role: 'user', content: 'first' }] });

    calls = [];
    await callChatCompletion({ messages: [{ role: 'user', content: 'second' }] });
    expect(calls.map((c) => c.model)).toEqual(['backup-model']);
  });

  it('strips Gemini-only extra_content before sending history to another provider', async () => {
    const { callChatCompletion } = await loadNarrator();
    stubFetch((model) => (model === 'backup-model' ? okResponse('ok') : overloaded()));

    await callChatCompletion({
      messages: [
        { role: 'user', content: 'q' },
        {
          role: 'assistant',
          content: null,
          extra_content: { google: { thought_signature: 'sig' } },
          tool_calls: [
            { id: 't1', type: 'function', function: { name: 'x', arguments: '{}' }, extra_content: { google: {} } },
          ],
        },
        { role: 'tool', content: '{}', tool_call_id: 't1' },
      ],
    });

    const geminiBody = JSON.stringify(calls[0]!.body);
    const groqBody = JSON.stringify(calls[2]!.body);
    expect(geminiBody).toContain('extra_content');
    expect(groqBody).not.toContain('extra_content');
    expect(groqBody).toContain('"tool_call_id":"t1"');
  });

  it('single endpoint: a 429 is not retried, and the next call skips the LLM without a request', async () => {
    vi.stubEnv('LLM_FALLBACK_MODEL', '');
    vi.stubEnv('LLM_BACKUP_PROVIDER', '');
    vi.resetModules();
    for (const [k, v] of Object.entries(ENV)) if (!k.startsWith('LLM_BACKUP') && k !== 'LLM_FALLBACK_MODEL') vi.stubEnv(k, v);
    const mod = await import('../src/services/ai/llmNarrator.js');
    mod.resetLlmFailoverState();
    stubFetch(() => new Response('{"error":{"code":429,"message":"quota"}}', { status: 429 }));

    await expect(mod.callChatCompletion({ messages: [{ role: 'user', content: 'a' }] })).rejects.toThrow(/HTTP 429/);
    expect(calls).toHaveLength(1);

    calls = [];
    await expect(mod.callChatCompletion({ messages: [{ role: 'user', content: 'b' }] })).rejects.toThrow(/pausing AI calls/);
    expect(calls).toHaveLength(0);
  });

  it('single endpoint: a transient 503 is still retried', async () => {
    vi.stubEnv('LLM_FALLBACK_MODEL', '');
    vi.stubEnv('LLM_BACKUP_PROVIDER', '');
    vi.resetModules();
    for (const [k, v] of Object.entries(ENV)) if (!k.startsWith('LLM_BACKUP') && k !== 'LLM_FALLBACK_MODEL') vi.stubEnv(k, v);
    const mod = await import('../src/services/ai/llmNarrator.js');
    mod.resetLlmFailoverState();
    let n = 0;
    stubFetch(() => (++n < 2 ? overloaded() : okResponse('recovered')));

    const msg = await mod.callChatCompletion({ messages: [{ role: 'user', content: 'x' }] });
    expect(msg.content).toBe('recovered');
    expect(calls).toHaveLength(2);
  });

  it('throws a clear error when every endpoint is down', async () => {
    const { callChatCompletion } = await loadNarrator();
    stubFetch(() => overloaded());
    await expect(callChatCompletion({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toThrow(
      /HTTP 503 for groq\/backup-model/,
    );
  });
});
