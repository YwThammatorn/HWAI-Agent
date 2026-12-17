import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { NodeIndex } from '../src/main/adapter/node-index.ts';
import { validateC4Submit, runC4LayoutAgent, c4ResultToCriterionScore, C4_CRITERION } from '../src/agent/C4/c4-layout-agent.ts';
import type { CriterionAgentResult } from '../src/agent/C4/criterion-agent.ts';
import type { AgentChatMessage, AgentLLM, LlmTurn, ToolChoice } from '../src/agent/C4/llm-client.ts';
import type { AgentTool } from '../src/agent/tools/index.ts';
import { makeIndex, FX_DOC, makeSnapshot } from './node-index.test.ts';

const index: NodeIndex = makeIndex();

/** ตัว LLM ปลอม — สคริปต์ท่าทีตอบทีละรอบ เพื่อไม่ต้องพึ่งเน็ต/API key */
class ScriptedLLM implements AgentLLM {
  readonly name = 'scripted';
  #turns: LlmTurn[] = [];
  constructor(turns: LlmTurn[]) {
    this.#turns = turns;
  }
  async chat(
    _messages: AgentChatMessage[],
    _tools: AgentTool[],
    toolChoice?: ToolChoice,
  ): Promise<LlmTurn> {
    // เมื่อถูกบังคับให้ submit — ตัวปลอมที่มีสคริปต์ "ยืนยันว่าถูกบังคับ" ใคร่ครวญตรงนี้
    const next = this.#turns.shift();
    if (!next) throw new Error('สคริปต์ LLM หมดก่อนจบ (เกิดการวนที่ไม่คาดคิด)');
    if (toolChoice && toolChoice !== 'auto') {
      assert.equal(toolChoice.function.name, 'submit_result');
    }
    return next;
  }
}

const toolCall = (id: string, name: string, args: object = {}) => ({
  id,
  name,
  arguments: JSON.stringify(args),
});

test('validateC4Submit — level ต้องอยู่ในระดับที่ rubric นิยาม (0–3 เท่านั้น)', () => {
  for (const bad of [-1, 4, 2.5]) {
    const verdict = validateC4Submit({ level: bad, reason: 'x', evidence: [] }, index);
    assert.equal(verdict.needsHuman, true);
    assert.match(verdict.reason, /ไม่ใช่ระดับที่ rubric นิยาม/);
  }
  // ระดับที่ถูกต้องพร้อมหลักฐานถูกต้อง — ผ่านปกติ
  const ok = validateC4Submit(
    { level: 3, reason: 'สม่ำเสมอ', evidence: [{ node_ids: ['0:2'], property: 'itemSpacing', observed_values: [12] }] },
    index,
  );
  assert.equal(ok.needsHuman, false);
  // ระดับ 0 (ไม่ผ่าน) ไม่ต้องมีหลักฐานเชิงบวกก็ได้
  const zero = validateC4Submit({ level: 0, reason: 'ไม่เป็นระบบเลย', evidence: [] }, index);
  assert.equal(zero.needsHuman, false);
});

test('validateC4Submit — หลักฐานอ้าง node id ที่ไม่มีใน snapshot ต้องถูกตัด', () => {
  const verdict = validateC4Submit(
    {
      level: 2,
      reason: 'gaps สม่ำเสมอ',
      evidence: [
        { node_ids: ['0:1'], property: 'gaps', observed_values: [16] },
        { node_ids: ['99:99'], property: 'gaps', observed_values: [16] },
      ],
    },
    index,
  );
  assert.equal(verdict.needsHuman, false);
  assert.equal(verdict.evidence.length, 1); // ตัวที่อ้างถูกต้องเท่านั้น
  assert.deepEqual(verdict.evidence[0].node_ids, ['0:1']);
  assert.equal(verdict.evidence_rejected!.length, 1);
  assert.match(verdict.evidence_rejected![0].reason, /ไม่มีใน snapshot/);

  // ถ้าเหลือหลักฐาน 0 ชิ้นและ level > 0 → needs-human
  const allBad = validateC4Submit(
    { level: 2, reason: 'x', evidence: [{ node_ids: ['99:99'], property: 'gaps' }] },
    index,
  );
  assert.equal(allBad.needsHuman, true);
  assert.equal(allBad.status, 'needs-human');
});

test('validateC4Submit — ค่าที่อ้างไม่ตรงกับ snapshot ต้องถูกตัด', () => {
  // อ้าง itemSpacing = 50 ทั้งที่ snapshot มีแค่ 12 (autolayout) และ 16/20 (bbox)
  const verdict = validateC4Submit(
    {
      level: 2,
      reason: 'x',
      evidence: [{ node_ids: ['0:2'], property: 'itemSpacing', observed_values: [50] }],
    },
    index,
  );
  assert.equal(verdict.evidence.length, 0);
  assert.equal(verdict.needsHuman, true);  const truthy = validateC4Submit(
    {
      level: 2,
      reason: 'x',
      evidence: [{ node_ids: ['0:2'], property: 'itemSpacing', observed_values: [12] }],
    },
    index,
  );
  assert.equal(truthy.evidence.length, 1);

  // อ้าง gap ที่คำนวณได้จริงจากขอบเขตของ Screen A (ค่า 16) ก็ผ่าน
  const gapsOk = validateC4Submit(
    {
      level: 2,
      reason: 'x',
      evidence: [{ node_ids: ['0:1'], property: 'gaps', observed_values: [16] }],
    },
    index,
  );
  assert.equal(gapsOk.evidence.length, 1);
}); 

test('runC4LayoutAgent — โมเดลเลือก tools เอง สรุปด้วย submit_result ได้ผลครบตาม Phase 4', async () => {
  const llm = new ScriptedLLM([
    { content: null, tool_calls: [toolCall('t1', 'list_frames')] },
    { content: null, tool_calls: [toolCall('t2', 'analyze_spacing', { node_ids: ['0:1', '0:2'] })] },
    {
      content: null,
      tool_calls: [
        toolCall('t3', 'submit_result', {
          level: 2,
          reason: 'โดยรวมสม่ำเสมอ ค่า gap 16 เท่ากันใน Screen A แต่แถว LABEL gap 20 และ Icon ขอบซ้ายคัดออก 1px',
          evidence: [
            { node_ids: ['1:11', '1:12', '1:13'], property: 'gaps', observed_values: [16], unit: 'px' },
            { node_ids: ['0:2'], property: 'itemSpacing', observed_values: [12], unit: 'px' },
          ],
        }),
      ],
    },
  ]);

  const result = await runC4LayoutAgent(makeSnapshot(), llm, { maxToolCalls: 6 });

  assert.equal(result.status, 'completed');
  assert.equal(result.level, 2);
  assert.equal(result.criterion_id, 'C4');
  assert.equal(result.evidence.length, 2);
  assert.deepEqual(result.coverage, { frames_total: 2, frames_inspected: 2 });
  assert.equal(
    result.tool_calls.filter((t) => t.tool !== 'submit_result').map((t) => t.tool).join(','),
    'list_frames,analyze_spacing',
  );

  const score = c4ResultToCriterionScore(result, index);
  assert.equal(score.criterionId, 'C4');
  assert.equal(score.score, 2);
  assert.equal(score.source, 'agent');
  assert.equal(score.needsHuman, false);
  assert.match(score.evidence[0].frameId, /^0:1$/);
});

test('runC4LayoutAgent — หมดงบ tool calls แล้วบังคับ submit สำเร็จ', async () => {
  const llm = new ScriptedLLM([
    { content: null, tool_calls: [toolCall('a', 'list_frames')] },
    { content: null, tool_calls: [toolCall('b', 'list_frames')] },
    { content: null, tool_calls: [toolCall('c', 'list_frames')] },
    {
      content: null, // รอบถูกบังคับ — ต้องยอม submit
      tool_calls: [
        toolCall('d', 'submit_result', {
          level: 1,
          reason: 'ยังตรวจไม่ครบจากหลักฐานเท่าที่มี',
          evidence: [{ node_ids: ['0:1'], property: 'gaps' }],
        }),
      ],
    },
  ]);

  const result = await runC4LayoutAgent(makeSnapshot(), llm, { maxToolCalls: 3 });
  assert.equal(result.status, 'completed');
  assert.equal(result.level, 1);
});

test('runC4LayoutAgent — โมเดลฝืนไม่ยอม submit หลังหมดงบ → จบด้วย stopped-limit', async () => {
  const llm = new ScriptedLLM([
    { content: null, tool_calls: [toolCall('a', 'list_frames')] },
    { content: null, tool_calls: [toolCall('b', 'list_frames')] },
    // รอบถูกบังคับแต่ฝืนเรียก tool อื่น (ตัวจริงจะไม่มี tool อื่นให้เรียกแล้ว)
    { content: null, tool_calls: [toolCall('c', 'list_frames')] },
    // รอบถูกบังคับครั้งที่สอง ยังฝืนเรียก tool อื่นอีก → ระบบหยุดเอง
    { content: null, tool_calls: [toolCall('d', 'list_frames')] },
  ]);

  const result: CriterionAgentResult = await runC4LayoutAgent(makeSnapshot(), llm, { maxToolCalls: 2 });
  assert.equal(result.status, 'stopped-limit');
  assert.equal(result.level, undefined);
  assert.equal(result.evidence.length, 0);

  const score = c4ResultToCriterionScore(result, index);
  assert.equal(score.needsHuman, true); // ติดธงให้อาจารย์ตรวจเอง ไม่ปล่อยคะแนนเดา
});

test('rubric C4 — ตรงกับ UXUI_Final_Rubric.xlsx (id, น้ำหนัก, CLO, ระดับ 0–3 ครบ)', () => {
  assert.equal(C4_CRITERION.id, 'C4');
  assert.equal(C4_CRITERION.weight, 10);
  assert.equal(C4_CRITERION.max, 3);
  assert.deepEqual(C4_CRITERION.cloIds, ['CLO1', 'CLO3']);
  assert.deepEqual(C4_CRITERION.levels.map((l) => l.score).sort(), [0, 1, 2, 3]);
  assert.equal(C4_CRITERION.layer, 'agent');
  // การแปลงเชิงเส้นตาม guide: level 2 → 2/3 × 10 ≈ 6.67
  assert.equal(Math.round((2 / 3) * 10 * 100) / 100, 6.67);
});
