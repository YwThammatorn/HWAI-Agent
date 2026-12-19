import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAICompatAgentLLM, TokenPacer, parseDurationSec } from '../src/agent/C4/llm-client.ts';
import type { AgentTool } from '../src/agent/tools/index.ts';

const tool: AgentTool = {
  name: 'list_frames',
  description: 'd',
  parameters: { type: 'object', properties: {} },
  execute: () => ({}),
};

test('OpenAICompatAgentLLM — tool_use_failed ลองใหม่พร้อมคำเตือนรายชื่อ tool แล้วสำเร็จ', async () => {
  const bodies: { messages: { role: string; content: string }[] }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) {
      return new Response(JSON.stringify({ error: { code: 'tool_use_failed', message: 'bad tool' } }), { status: 400 });
    }
    return new Response(
      JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: '1', function: { name: 'list_frames', arguments: '{}' } }] } }] }),
      { status: 200 },
    );
  }) as typeof fetch;
  try {
    const llm = new OpenAICompatAgentLLM({ name: 't', baseUrl: 'http://x', model: 'm' });
    const turn = await llm.chat([{ role: 'user', content: 'hi' }], [tool]);
    assert.equal(turn.tool_calls[0].name, 'list_frames');
    assert.equal(bodies.length, 2);
    const last = bodies[1].messages.at(-1)!;
    assert.match(last.content, /list_frames/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('OpenAICompatAgentLLM — tool_use_failed ซ้ำเกิน 2 ครั้งแล้วโยน error ไม่วนไม่รู้จบ', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response(JSON.stringify({ error: { code: 'tool_use_failed' } }), { status: 400 });
  }) as typeof fetch;
  try {
    const llm = new OpenAICompatAgentLLM({ name: 't', baseUrl: 'http://x', model: 'm' });
    await assert.rejects(llm.chat([{ role: 'user', content: 'hi' }], [tool]), /tool_use_failed/);
    assert.equal(calls, 3);
  } finally {
    globalThis.fetch = realFetch;
  }
});

const ok = () =>
  new Response(JSON.stringify({ usage: { total_tokens: 100 }, choices: [{ message: { content: 'ok' } }] }), { status: 200 });

test('OpenAICompatAgentLLM — 429 รอตาม header retry-after แล้วลองใหม่สำเร็จ', async () => {
  const realFetch = globalThis.fetch;
  const waits: number[] = [];
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return calls === 1
      ? new Response('rate limit', { status: 429, headers: { 'retry-after': '7' } })
      : ok();
  }) as typeof fetch;
  try {
    const llm = new OpenAICompatAgentLLM({ name: 't', baseUrl: 'http://x', model: 'm', sleep: async (ms) => void waits.push(ms) });
    const turn = await llm.chat([{ role: 'user', content: 'hi' }], [tool]);
    assert.equal(turn.content, 'ok');
    assert.deepEqual(waits, [8000]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('OpenAICompatAgentLLM — 429 ไม่มี header ใช้ backoff ทวีคูณ และหยุดเมื่อครบ maxAttempts', async () => {
  const realFetch = globalThis.fetch;
  const waits: number[] = [];
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response('rate limit', { status: 429 });
  }) as typeof fetch;
  try {
    const llm = new OpenAICompatAgentLLM({
      name: 't', baseUrl: 'http://x', model: 'm', maxAttempts: 3, sleep: async (ms) => void waits.push(ms),
    });
    await assert.rejects(llm.chat([{ role: 'user', content: 'hi' }], [tool]), /429/);
    assert.equal(calls, 3);
    assert.deepEqual(waits, [6000, 11000]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('parseDurationSec — อ่านรูปแบบเวลาของ Groq', () => {
  assert.equal(parseDurationSec('7.66s'), 7.66);
  assert.equal(parseDurationSec('2m59.56s'), 179.56);
  assert.equal(parseDurationSec('250ms'), 0.25);
  assert.equal(parseDurationSec('3'), 3);
  assert.equal(parseDurationSec('abc'), null);
});

test('TokenPacer — ชะลอก่อนส่งเมื่อ token ใน 60 วินาทีจะเกินเพดาน', async () => {
  let t = 0;
  const waits: number[] = [];
  const pacer = new TokenPacer(1000, async (ms) => { waits.push(ms); t += ms; }, () => t);
  await pacer.reserve(600);
  await pacer.reserve(300); // รวม 900 ยังไม่เกิน
  assert.equal(waits.length, 0);
  await pacer.reserve(400); // 1300 > 1000 → ต้องรอให้ 600 แรกหลุดหน้าต่าง
  assert.equal(waits.length, 1);
  assert.ok(waits[0] >= 60_000);
});

test('TokenPacer — ปรับค่าประมาณเป็น usage จริง และ limit 0 = ไม่คุม', async () => {
  let t = 0;
  const waits: number[] = [];
  const pacer = new TokenPacer(1000, async (ms) => { waits.push(ms); t += ms; }, () => t);
  const settle = await pacer.reserve(900);
  settle(100); // ใช้จริงแค่ 100
  await pacer.reserve(800); // 100 + 800 พอดีโควตา ไม่ต้องรอ
  assert.equal(waits.length, 0);
  const off = new TokenPacer(0, async () => { throw new Error('ไม่ควรรอ'); });
  await off.reserve(1_000_000);
});

test('OpenAICompatAgentLLM — usageSummary นับ request ทั้งที่สำเร็จและโดน 429 พร้อม token', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return calls === 1
      ? new Response('rate limit', { status: 429, headers: { 'retry-after': '1' } })
      : new Response(JSON.stringify({ usage: { prompt_tokens: 50, completion_tokens: 7 }, choices: [{ message: { content: 'ok' } }] }), { status: 200 });
  }) as typeof fetch;
  try {
    const llm = new OpenAICompatAgentLLM({ name: 't', baseUrl: 'http://x', model: 'm', sleep: async () => {} });
    await llm.chat([{ role: 'user', content: 'hi' }], [tool]);
    assert.deepEqual(llm.usageSummary(), {
      requests: 2, succeeded: 1, rateLimited: 1, otherErrors: 0, inputTokens: 50, outputTokens: 7,
    });
  } finally {
    globalThis.fetch = realFetch;
  }
});
