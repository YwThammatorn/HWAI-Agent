import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateC4Submit } from '../src/agent/C4/c4-layout-agent.ts';
import { makeIndex } from './node-index.test.ts';

// fixture: 0:2 = auto-layout itemSpacing 12 / padding 8 ทุกด้าน · 0:1 = ไม่มี auto-layout ลูกห่าง 20,16,16
const index = makeIndex();
const submit = (evidence: unknown[]) => validateC4Submit({ level: 2, reason: 'ทดสอบ', evidence }, index);

test('padding เป็น object {left,right} — เทียบทีละ key และผ่านเมื่อค่าตรง (เดิมถูกตัดเป็น "ค่า (ว่าง)")', () => {
  const v = submit([{ node_ids: ['0:2'], property: 'padding', observed_values: [{ left: 8, right: 8 }] }]);
  assert.equal(v.evidence.length, 1);
  assert.equal(v.evidence_rejected?.length ?? 0, 0);
  // ค่าที่เก็บไว้ต้องเป็นข้อความอ่านได้ ไม่ใช่ [object Object]
  assert.deepEqual(v.evidence[0].observed_values, ['left=8, right=8']);
});

test('padding object — key เดียวผิดก็ตัดทั้งชิ้น', () => {
  const v = submit([{ node_ids: ['0:2'], property: 'padding', observed_values: [{ left: 8, right: 32 }] }]);
  assert.equal(v.evidence.length, 0);
  assert.match(v.evidence_rejected![0].reason, /right=32/);
});

test('spacing — ต้องตรงทุกค่า ไม่ใช่แค่ค่าใดค่าหนึ่ง (เดิม [12, 99] ผ่านเพราะ 12 ตรง)', () => {
  const ok = submit([{ node_ids: ['0:2'], property: 'itemSpacing', observed_values: [12] }]);
  assert.equal(ok.evidence.length, 1);
  const bad = submit([{ node_ids: ['0:2', '0:2'], property: 'itemSpacing', observed_values: [12, 99] }]);
  assert.equal(bad.evidence.length, 0);
  assert.match(bad.evidence_rejected![0].reason, /99/);
});

test('spacing — จำนวนค่าเท่าจำนวน node จับคู่ตามลำดับ: ค่าของ node อื่นมาปนไม่ได้', () => {
  // 0:2 itemSpacing 12 · 0:1 ช่องไฟลูก 16/20 — สลับกันต้องไม่ผ่าน
  const swapped = submit([{ node_ids: ['0:2', '0:1'], property: 'gaps', observed_values: [16, 12] }]);
  assert.equal(swapped.evidence.length, 0);
  const right = submit([{ node_ids: ['0:2', '0:1'], property: 'gaps', observed_values: [12, 16] }]);
  assert.equal(right.evidence.length, 1);
});

test('spacing — อ้างช่องไฟระหว่าง sibling สองตัว (Row1→Row2 = 16) ผ่าน และค่าผิดไม่ผ่าน', () => {
  const ok = submit([{ node_ids: ['1:11', '1:12'], property: 'gaps', observed_values: [16] }]);
  assert.equal(ok.evidence.length, 1);
  const bad = submit([{ node_ids: ['1:11', '1:12'], property: 'gaps', observed_values: [24] }]);
  assert.equal(bad.evidence.length, 0);
});

test('observed_values ที่ไม่มีตัวเลขเลย (เช่น object ว่าง) → ตัดทิ้ง ไม่ผ่านโดยปริยาย', () => {
  const v = submit([{ node_ids: ['0:2'], property: 'padding', observed_values: [{}] }]);
  assert.equal(v.evidence.length, 0);
});

test('verified_by — บันทึกว่าตรวจค่ากับอะไร และ evidence ที่ไม่มี observed_values ถูกระบุว่าไม่ได้ตรวจ', () => {
  const auto = submit([{ node_ids: ['0:2'], property: 'itemSpacing', observed_values: [12] }]);
  assert.match(auto.evidence[0].verified_by!, /itemSpacing/);
  const bbox = submit([{ node_ids: ['0:1'], property: 'gaps', observed_values: [16] }]);
  assert.match(bbox.evidence[0].verified_by!, /analyze_spacing/);
  const sib = submit([{ node_ids: ['1:11', '1:12'], property: 'gaps', observed_values: [16] }]);
  assert.match(sib.evidence[0].verified_by!, /geometry/);
  const none = submit([{ node_ids: ['0:2'], property: 'itemSpacing' }]);
  assert.match(none.evidence[0].verified_by!, /ไม่ได้ตรวจ/);
});
