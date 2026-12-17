import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAICompatAgentLLM } from '../src/agent/C4/llm-client.ts';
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
