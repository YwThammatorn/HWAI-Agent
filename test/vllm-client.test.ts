import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  OpenAICompatAgentLLM,
  Semaphore,
  LlmUnavailableError,
  backoffWithJitterMs,
  fitMessagesToContext,
  isTransientError,
} from '../src/agent/C4/llm-client.ts';
import { loadLlmConfig, createAgentLlmFromEnv } from '../src/agent/C4/llm-config.ts';
import type { AgentTool } from '../src/agent/tools/index.ts';

const tool: AgentTool = { name: 'list_frames', description: 'd', parameters: { type: 'object', properties: {} }, execute: () => ({}) };
const chatOk = (content = 'ok') => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
const modelsOk = (ids: string[]) => new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status: 200 });

async function withFetch<T>(f: typeof fetch, fn: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = f;
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}

test('loadLlmConfig — ไม่ตั้ง LLM_BASE_URL = null (ใช้ Groq เดิม)', () => {
  assert.equal(loadLlmConfig({}), null);
});

test('loadLlmConfig — ตัด /v1 ท้าย URL, ค่าเริ่มต้น, เพดาน max_tokens 16384', () => {
  const c = loadLlmConfig({ LLM_BASE_URL: 'http://localhost:8000/v1/', LLM_MODEL: 'Qwen/Qwen3-4B-Instruct-2507', LLM_MAX_TOKENS: '99999' })!;
  assert.equal(c.baseUrl, 'http://localhost:8000');
  assert.equal(c.maxTokens, 16384);
  assert.equal(c.concurrency, 4);
  assert.equal(c.timeoutMs, 120000);
  assert.equal(c.contextTokens, 32768);
  assert.equal(c.apiKey, undefined);
});

test('loadLlmConfig — ตั้ง URL แต่ไม่ตั้งโมเดล = error ชัดเจน', () => {
  assert.throws(() => loadLlmConfig({ LLM_BASE_URL: 'http://x/v1' }), /LLM_MODEL/);
});

test('createAgentLlmFromEnv — ไม่มีทั้ง vLLM และ Groq = error ภาษาไทย; vLLM ชื่อขึ้นต้น vllm:', () => {
  assert.throws(() => createAgentLlmFromEnv({}), /LLM_BASE_URL/);
  const llm = createAgentLlmFromEnv({ LLM_BASE_URL: 'http://localhost:8000/v1', LLM_MODEL: 'm' });
  assert.equal(llm.name, 'vllm:m');
});

test('ส่ง temperature/top_p/top_k/max_tokens/Authorization ตาม config', async () => {
  let body: Record<string, unknown> = {};
  let url = '';
  let auth = '';
  await withFetch((async (u: string, init: { body: string; headers: Record<string, string> }) => {
    url = u;
    body = JSON.parse(init.body);
    auth = init.headers.authorization;
    return chatOk();
  }) as unknown as typeof fetch, async () => {
    const llm = new OpenAICompatAgentLLM({ name: 'vllm:m', baseUrl: 'http://h:8000', model: 'm', apiKey: 'k', temperature: 0.3, topP: 0.8, topK: 20, maxTokens: 777 });
    await llm.chat([{ role: 'user', content: 'hi' }], []);
  });
  assert.equal(url, 'http://h:8000/v1/chat/completions');
  assert.equal(auth, 'Bearer k');
  assert.deepEqual([body.temperature, body.top_p, body.top_k, body.max_tokens], [0.3, 0.8, 20, 777]);
});

test('Semaphore — พร้อมกันไม่เกิน limit และทำงานครบทุกงาน', async () => {
  const s = new Semaphore(2);
  let active = 0;
  let peak = 0;
  await Promise.all(
    Array.from({ length: 7 }, () =>
      s.run(async () => {
        peak = Math.max(peak, ++active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
      }),
    ),
  );
  assert.equal(peak, 2);
  assert.equal(active, 0);
});

test('isTransientError / backoff — 5xx, network, timeout ลองใหม่; 4xx ไม่; backoff ไม่เกินเพดาน', async () => {
  assert.equal(isTransientError(new TypeError('fetch failed')), true);
  assert.equal(isTransientError(Object.assign(new Error('t'), { name: 'TimeoutError' })), true);
  assert.equal(backoffWithJitterMs(0, 1000, 30000, () => 0), 500);
  assert.equal(backoffWithJitterMs(10, 1000, 30000, () => 1), 30000);
});

test('5xx ลองใหม่แล้วสำเร็จ (รอแบบ backoff)', async () => {
  let calls = 0;
  const waits: number[] = [];
  await withFetch((async () => (++calls < 3 ? new Response('boom', { status: 503 }) : chatOk('fine'))) as unknown as typeof fetch, async () => {
    const llm = new OpenAICompatAgentLLM({ name: 'vllm:m', baseUrl: 'http://x', model: 'm', transientRetries: 3, sleep: async (ms) => void waits.push(ms), random: () => 0 });
    assert.equal((await llm.chat([{ role: 'user', content: 'hi' }], [])).content, 'fine');
  });
  assert.equal(calls, 3);
  assert.deepEqual(waits, [500, 1000]);
});

test('4xx ไม่ลองใหม่', async () => {
  let calls = 0;
  await withFetch((async () => (calls++, new Response('bad', { status: 400 }))) as unknown as typeof fetch, async () => {
    const llm = new OpenAICompatAgentLLM({ name: 'vllm:m', baseUrl: 'http://x', model: 'm', transientRetries: 3, sleep: async () => {} });
    await assert.rejects(llm.chat([{ role: 'user', content: 'hi' }], []), /400/);
  });
  assert.equal(calls, 1);
});

test('endpoint ล่ม: retry หมดแล้ว health check ล้ม → LlmUnavailableError ข้อความเข้าใจได้ ไม่ crash', async () => {
  await withFetch((async () => {
    throw new TypeError('fetch failed');
  }) as unknown as typeof fetch, async () => {
    const llm = new OpenAICompatAgentLLM({ name: 'vllm:m', baseUrl: 'http://x', model: 'm', healthCheck: true, transientRetries: 2, sleep: async () => {} });
    await assert.rejects(llm.chat([{ role: 'user', content: 'hi' }], []), (e: Error) => e instanceof LlmUnavailableError && /SSH tunnel/.test(e.message) && e.reason === 'server-down');
  });
});

test('health check ก่อน request แรก — โมเดลไม่ตรงชื่อ = model-missing; ตรงชื่อ = ผ่านและเช็คครั้งเดียว', async () => {
  const urls: string[] = [];
  const f = (ids: string[]) => (async (u: string) => (urls.push(u), u.endsWith('/v1/models') ? modelsOk(ids) : chatOk())) as unknown as typeof fetch;
  await withFetch(f(['other']), async () => {
    const llm = new OpenAICompatAgentLLM({ name: 'vllm:m', baseUrl: 'http://x', model: 'm', healthCheck: true });
    // server ตอบ /models ได้ → ผ่านด่านแรก (ยังส่ง chat ได้) แต่ healthCheck() รายงาน modelFound=false
    assert.equal((await llm.healthCheck()).modelFound, false);
  });
  urls.length = 0;
  await withFetch(f(['m']), async () => {
    const llm = new OpenAICompatAttrLLM();
    await llm.chat([{ role: 'user', content: 'a' }], []);
    await llm.chat([{ role: 'user', content: 'b' }], []);
  });
  assert.equal(urls.filter((u) => u.endsWith('/v1/models')).length, 1);
  function OpenAICompatAttrLLM() {
    return new OpenAICompatAgentLLM({ name: 'vllm:m', baseUrl: 'http://x', model: 'm', healthCheck: true });
  }
});

test('โมเดลพิมพ์ tool call เป็นข้อความ → log เตือนชัดเจน', async () => {
  const warns: string[] = [];
  const realWarn = console.warn;
  console.warn = (...a: unknown[]) => void warns.push(a.join(' '));
  try {
    await withFetch((async () => chatOk('<tool_call>{"name":"list_frames","arguments":{}}</tool_call>')) as unknown as typeof fetch, async () => {
      const llm = new OpenAICompatAgentLLM({ name: 'vllm:m', baseUrl: 'http://x', model: 'm' });
      const turn = await llm.chat([{ role: 'user', content: 'hi' }], [tool]);
      assert.equal(turn.tool_calls.length, 0);
    });
  } finally {
    console.warn = realWarn;
  }
  assert.ok(warns.some((w) => /tool-call-parser/.test(w)));
});

test('fitMessagesToContext — ย่อ tool เก่าให้พอดีงบ, เก็บ tool ล่าสุดเต็ม, ล้นจริง = throw', () => {
  const big = 'ก'.repeat(20000);
  const msgs = [
    { role: 'system' as const, content: 'sys' },
    { role: 'user' as const, content: 'go' },
    { role: 'tool' as const, tool_call_id: '1', content: big },
    { role: 'tool' as const, tool_call_id: '2', content: big },
    { role: 'tool' as const, tool_call_id: '3', content: 'latest' },
  ];
  const r = fitMessagesToContext(msgs, 2000);
  assert.equal(r.trimmed, true);
  assert.equal((r.messages[4] as { content: string }).content, 'latest');
  assert.ok((r.messages[2] as { content: string }).content.length < 1000);
  assert.throws(() => fitMessagesToContext([{ role: 'user', content: big }], 100), /context/);
});

import { EVAL_CASES } from '../src/agent/eval/llm-cases.ts';
import { TOOLS_BY_NAME } from '../src/agent/tools/index.ts';

test('ชุดเคส eval — 20-50 เคส id ไม่ซ้ำ และ tool ที่คาดมีอยู่จริง', () => {
  assert.ok(EVAL_CASES.length >= 20 && EVAL_CASES.length <= 50);
  assert.equal(new Set(EVAL_CASES.map((c) => c.id)).size, EVAL_CASES.length);
  for (const c of EVAL_CASES.filter((x) => x.kind === 'tool')) assert.ok(TOOLS_BY_NAME.has(c.expectTool!), c.id);
});
