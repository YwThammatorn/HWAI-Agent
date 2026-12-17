import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentGrade, assertMayLeaveFaculty } from '../src/main/agent-grade.ts';
import { MockAgentLLM } from '../src/agent/C4/mock-llm.ts';
import { getAgentFactory } from '../src/agent/C4/registry.ts';
import { C4_CRITERION } from '../src/agent/C4/c4-layout-agent.ts';
import type { Criterion, Rubric } from '../src/types.ts';
import { makeSnapshot } from './node-index.test.ts';

const identity = { students: [{ id: '6501234', name: 'Somchai Jaidee', email: 's@uni.ac.th' }] };

const C1: Criterion = {
  id: 'C1',
  name: 'เกณฑ์ที่ยังไม่มี agent',
  weight: 0.5,
  max: 3,
  layer: 'agent',
  levels: [{ score: 0, label: 'ไม่ผ่าน', anchor: 'x' }, { score: 3, label: 'ดี', anchor: 'y' }],
  cloIds: [],
};

const rubric: Rubric = {
  id: 'r1',
  version: '1',
  assignment: 'test',
  criteria: [C1, { ...C4_CRITERION, weight: 0.5 }],
};

test('registry — มี agent ของ C4 เท่านั้น เกณฑ์อื่นคืน undefined', () => {
  assert.ok(getAgentFactory('C4'));
  assert.equal(getAgentFactory('C1'), undefined);
  assert.equal(getAgentFactory('toString'), undefined);
});

test('agentGrade — เกณฑ์ที่ไม่มี agent เป็น needsHuman และไม่นับในคะแนนรวม', async () => {
  const { record, frames } = await agentGrade({
    snapshot: makeSnapshot(),
    rubric,
    llm: new MockAgentLLM(),
    identity,
    externalUseConsent: true,
  });

  assert.equal(record.status, 'awaiting-instructor');
  assert.equal(record.scores.length, 2);
  const c1 = record.scores.find((s) => s.criterionId === 'C1')!;
  assert.equal(c1.needsHuman, true);
  assert.equal(c1.agentStatus, 'no-agent');

  const c4 = record.scores.find((s) => s.criterionId === 'C4')!;
  assert.equal(c4.needsHuman, false);
  assert.equal(c4.score, 0);

  assert.deepEqual(record.gradedCriteria, { graded: 1, total: 2 });
  assert.equal(record.weightedTotal, 0); // level 0 ของ C4 ที่เดียว
  assert.ok(record.toolCalls!.some((t) => t.criterionId === 'C4' && t.tool === 'list_frames'));
  assert.ok(frames.length >= 2);
  assert.doesNotMatch(record.alias, /Somchai/);
});

test('agentGrade — ปฏิเสธ LLM ภายนอกเมื่อไม่มีความยินยอมรายชิ้น', async () => {
  const external = { name: 'groq-agent:x', chat: async () => ({ content: null, tool_calls: [] }) };
  await assert.rejects(
    agentGrade({ snapshot: makeSnapshot(), rubric, llm: external, identity }),
    /ปฏิเสธการส่งออก/,
  );
  assert.doesNotThrow(() => assertMayLeaveFaculty(undefined, 'vllm:qwen'));
  assert.throws(() => assertMayLeaveFaculty(undefined, 'groq-agent:x'), /ปฏิเสธการส่งออก/);
});

test('agentGrade — เกณฑ์ layer = human ไม่เรียก agent และเป็น needsHuman (human-only)', async () => {
  const H: Criterion = { ...C4_CRITERION, id: 'C4', layer: 'human', weight: 1 };
  const { record } = await agentGrade({
    snapshot: makeSnapshot(),
    rubric: { ...rubric, criteria: [H] },
    llm: new MockAgentLLM(),
    identity,
    externalUseConsent: true,
  } as Parameters<typeof agentGrade>[0]);
  assert.equal(record.scores[0].needsHuman, true);
  assert.equal(record.scores[0].agentStatus, 'human-only');
  assert.equal(record.toolCalls?.length ?? 0, 0);
});
