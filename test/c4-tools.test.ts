import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { NodeIndex } from '../src/main/adapter/node-index.ts';
import { analyzeSpacingTool } from '../src/agent/tools/analyze-spacing.ts';
import { listFramesTool } from '../src/agent/tools/list-frames.ts';
import { searchNodesTool } from '../src/agent/tools/search-nodes.ts';
import { getNodeTool } from '../src/agent/tools/get-node.ts';
import { getChildrenTool } from '../src/agent/tools/get-children.ts';
import { CRITERION_AGENT_TOOLS } from '../src/agent/tools/index.ts';
import type { SpacingAnalysis } from '../src/agent/tools/tool-types.ts';
import { makeIndex } from './node-index.test.ts';

const index: NodeIndex = makeIndex();

test('list_frames — คืนหน้าจอเรียงตามตำแหน่ง พร้อมขนาดและ auto layout', () => {
  const out = listFramesTool.execute(index, {}) as {
    total_frames: number;
    frames: { id: string; name: string; size: string; has_auto_layout: boolean }[];
  };
  assert.equal(out.total_frames, 2);
  assert.deepEqual(out.frames.map((f) => f.id), ['0:1', '0:2']);
  assert.equal(out.frames[0].name, 'Screen A');
  assert.equal(out.frames[1].has_auto_layout, true);
});

test('search_nodes — กรองตาม type, ชื่อ (ไม่ case-sensitive) และจำกัดจำนวน', () => {
  const byType = searchNodesTool.execute(index, { type: 'TEXT' }) as { nodes: { id: string }[] };
  assert.deepEqual(byType.nodes.map((n) => n.id), ['1:14']);

  const byName = searchNodesTool.execute(index, { name: 'ROW' }) as { nodes: { id: string }[] };
  assert.equal(byName.nodes.length, 3);

  const byFrame = searchNodesTool.execute(index, { frame: '0:2' }) as { nodes: { id: string }[] };
  assert.deepEqual(byFrame.nodes.map((n) => n.id), ['0:2', '2:11']);
  // อ้างหน้าจอที่ไม่มีจริง → error

  const nothing = searchNodesTool.execute(index, {}) as { error: string };
  assert.match(nothing.error, /อย่างน้อย 1 อย่าง/);

  const badFrame = searchNodesTool.execute(index, { frame: '99:1' }) as { error: string };
  assert.match(badFrame.error, /ไม่พบ node id/);
});

test('get_node — ให้ properties ครบพร้อม parent และลูกโดยตรง', () => {
  const out = getNodeTool.execute(index, { node_id: '1:3' }) as {
    id: string;
    parent: { id: string };
    direct_children: { id: string }[];
  };
  assert.equal(out.id, '1:3');
  assert.equal(out.parent.id, '0:1');
  assert.deepEqual(out.direct_children.map((c) => c.id), ['1:31']);

  const missing = getNodeTool.execute(index, { node_id: '55:5' }) as { error: string };
  assert.match(missing.error, /ไม่พบ node id/);
});

test('get_children — ต้นไม้ลึกตาม depth พร้อมนับ node ในผลลัพธ์', () => {
  const shallow = getChildrenTool.execute(index, { node_id: '0:1', depth: 1 }) as {
    total_nodes_in_output: number;
    tree: { children: unknown[] };
  };
  assert.equal(shallow.total_nodes_in_output, 6); // root + ลูกโดยตรง 5 ตัว
  const deep = getChildrenTool.execute(index, { node_id: '0:1', depth: 3 }) as {
    total_nodes_in_output: number;
  };
  assert.equal(deep.total_nodes_in_output, 7); // + Icon หลานของ Group

  const missing = getChildrenTool.execute(index, { node_id: 'NOPE' }) as { error: string };
  assert.match(missing.error, /ไม่พบ node id/);
});

test('analyze_spacing — ช่องไฟจาก bbox ต้องตรงค่าที่คำนวณด้วยมือ (gap 16)', () => {
  const out = analyzeSpacingTool.execute(index, { node_ids: ['0:1'] }) as SpacingAnalysis;
  const report = out.per_node[0];
  assert.equal(report.strategy, 'bbox');
  assert.deepEqual(report.gaps, [20, 16, 16]); // LABEL→Row1 gap 20, Row→Row gaps 16
  // โน้ต: ช่องที่พบทั้งหมดคือ 16 (แถว) และ 20 (LABEL ถึง Row1)
  assert.deepEqual(report.distinct.gaps, [16, 20]);
  assert.equal(report.evenly_spaced, false); // เพราะมี 2 ค่า
  assert.equal(report.distinct.left.includes(24), true);
});

test('analyze_spacing — โหมด autolayout ใช้ itemSpacing จริงจาก Figma', () => {
  const out = analyzeSpacingTool.execute(index, { node_ids: ['0:2'] }) as SpacingAnalysis;
  const report = out.per_node[0];
  assert.equal(report.strategy, 'autolayout');
  assert.deepEqual(report.gaps, [12]);
  assert.deepEqual(report.padding, { left: 8, right: 8, top: 8, bottom: 8 });
  assert.equal(report.evenly_spaced, true);
});

test('analyze_spacing — หลาย node รวม spacing_values_found ข้ามหน้าจอ + ตรวจ id ที่ไม่รู้จัก', () => {
  const out = analyzeSpacingTool.execute(index, { node_ids: ['0:1', '0:2'] }) as SpacingAnalysis;
  assert.deepEqual(out.spacing_values_found, [12, 16, 20]);
  assert.equal(out.uneven_nodes, 1); // 0:1 มี 2 ค่า gap

  const bad = analyzeSpacingTool.execute(index, { node_ids: [] }) as { error: string };
  assert.match(bad.error, /อย่างน้อย 1 ตัว/);

  const unknown = analyzeSpacingTool.execute(index, { node_ids: ['77:7'] }) as { error: string };
  assert.match(unknown.error, /ไม่พบ node id/);
});

test('tools — ครบ 5 ตัวตาม guide และชื่อไม่ซ้ำ', () => {
  assert.equal(CRITERION_AGENT_TOOLS.length, 5);
  const names = new Set(CRITERION_AGENT_TOOLS.map((t) => t.name));
  assert.deepEqual(
    [...names].sort(),
    ['analyze_spacing', 'get_children', 'get_node', 'list_frames', 'search_nodes'].sort(),
  );
});
