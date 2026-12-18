import test from 'node:test';
import assert from 'node:assert/strict';
import { siblingGaps, gapsBetween } from '../src/agent/tools/geometry.ts';
import { analyzeSpacingTool } from '../src/agent/tools/analyze-spacing.ts';
import type { SpacingAnalysis } from '../src/agent/tools/tool-types.ts';
import { makeIndex } from './node-index.test.ts';

test('siblingGaps — สามกล่องเรียงแนวนอน ช่องไฟแนวนอนต้องได้ครบทั้งสองคู่ แม้ลำดับ y ไม่เรียงตาม x', () => {
  // ถ้าลำดับ y ต่างจากลำดับ x (บัคเดิมของ pairwiseGaps ใช้ byY ในลูปแนวนอน) ค่าต้องไม่เพี้ยน
  const boxes = [
    { id: 'C', x: 200, y: 0, w: 80, h: 50 },
    { id: 'A', x: 0, y: 10, w: 80, h: 40 },
    { id: 'B', x: 100, y: 5, w: 80, h: 45 },
  ];
  const h = siblingGaps(boxes).filter((p) => p.axis === 'h');
  assert.deepEqual(
    h.map((p) => [p.from, p.to, p.gap]),
    [
      ['A', 'B', 20],
      ['B', 'C', 20],
    ],
  );
});

test('siblingGaps — ไม่นับคู่ที่ไม่ได้อยู่แถว/คอลัมน์เดียวกัน และไม่นับกล่องที่ทับกัน', () => {
  const boxes = [
    { id: 'L', x: 0, y: 0, w: 100, h: 50 },
    { id: 'R', x: 200, y: 300, w: 100, h: 50 }, // คนละแถวกับ L → ไม่มีช่องไฟแนวนอน
    { id: 'O1', x: 0, y: 500, w: 100, h: 50 },
    { id: 'O2', x: 0, y: 520, w: 100, h: 50 }, // ทับ O1 → ไม่นับ
  ];
  const pairs = siblingGaps(boxes);
  assert.equal(pairs.some((p) => p.axis === 'h'), false);
  assert.equal(pairs.some((p) => p.from === 'O1' && p.to === 'O2'), false);
});

test('gapsBetween — ช่องไฟระหว่าง node ที่อ้างเอง (Row1→Row2 = 16)', () => {
  const index = makeIndex();
  const pairs = gapsBetween(index, ['1:11', '1:12']);
  assert.deepEqual(pairs, [{ from: '1:11', to: '1:12', axis: 'v', gap: 16 }]);
});

test('analyze_spacing — รายงาน pairs พร้อม id ตรงกับ gaps และใช้สูตรเดียวกับ gapsBetween', () => {
  const index = makeIndex();
  const out = analyzeSpacingTool.execute(index, { node_ids: ['0:1'] }) as SpacingAnalysis;
  const report = out.per_node[0];
  const v = (report.pairs ?? []).filter((p) => p.axis === 'v');
  assert.deepEqual(v.map((p) => p.gap), report.gaps);
  assert.deepEqual(
    v.map((p) => [p.from, p.to]),
    [['1:14', '1:11'], ['1:11', '1:12'], ['1:12', '1:13']],
  );
  // validator เรียก gapsBetween กับ id เดียวกันต้องได้ค่าเหมือนที่ tool รายงาน
  const ids = v.map((p) => p.from).concat(v.at(-1)!.to);
  assert.deepEqual(gapsBetween(index, ids).filter((p) => p.axis === 'v'), v);
});
