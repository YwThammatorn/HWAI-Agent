import type { NodeIndex, NodeRecord } from '../../main/adapter/node-index.ts';
import type { AgentTool, SpacingAnalysis, SpacingReport } from './tool-types.ts';
import { round1, siblingGaps } from './geometry.ts';

/**
 * analyze_spacing() — คำนวณระยะห่างและ Alignment **ด้วยโค้ด** ไม่ใช่ให้ LLM คำนวณเอง
 * (ตามข้อเสนอใน guide §Phase 2: คำนวณจาก absoluteBoundingBox, Auto Layout
 * Properties และความสัมพันธ์ของ Nodes)
 *
 * ต่อ node หนึ่งตัว:
 *   - ถ้ามี Auto Layout (layoutMode ≠ NONE) → ใช้ itemSpacing/padding จริงจาก Figma
 *   - ไม่มี → คำนวณช่องไฟจาก bbox ของลูก: ช่องว่างแนวตั้ง (sort ด้วย y) และแนวนอน (sort ด้วย x)
 *   - รายงานค่าซ้ำที่แตกต่างกัน (distinct) ของ gap, ขอบซ้าย, ขอบขวา, ขอบบน
 *     พร้อม tolerance 1px — ค่าเกิน 1 ชุด = จุดที่ไม่สม่ำเสมอ
 */
export const analyzeSpacingTool: AgentTool = {
  name: 'analyze_spacing',
  description:
    'คำนวณระยะห่าง (gaps) ระหว่างองค์ประกอบลูกของ node ที่กำหนด และความสม่ำเสมอของการจัดแนว ' +
    '(ขอบซ้าย/ขวา/บน, ค่า itemSpacing ที่แตกต่างกัน) พร้อมสรุปว่า spacing สม่ำเสมอหรือไม่ ' +
    'ผลมีช่องไฟรายคู่ (pairs: from→to พร้อม id) ให้อ้างเป็นหลักฐานได้ ผลการคำนวณทำด้วยโค้ดจากพิกัดจริงใน Figma — รับ node_ids ได้หลายตัวเพื่อเทียบข้ามหน้าจอ',
  parameters: {
    type: 'object',
    properties: {
      node_ids: {
        type: 'array',
        items: { type: 'string' },
        description: 'node id ที่จะวิเคราะห์ (ควรเป็นหน้าจอหรือกลุ่มที่มีลูก) ต้องได้ id จาก tool ก่อนหน้า',
      },
    },
    required: ['node_ids'],
  },
  execute(index: NodeIndex, args: Record<string, unknown>): unknown {
    const ids = Array.isArray(args.node_ids) ? args.node_ids.map(String) : [];
    if (ids.length === 0) {
      return { error: 'node_ids ต้องเป็นอาร์เรย์ของ node id อย่างน้อย 1 ตัว' };
    }
    const unknown = ids.filter((id) => !index.nodes.has(id));
    if (unknown.length > 0) {
      return { error: `ไม่พบ node id: ${unknown.join(', ')} — ต้องได้ id จาก tool ก่อนหน้าเท่านั้น` };
    }

    const perNode = ids.map((id) => analyzeNode(index, index.nodes.get(id)!));

    const spacingValues = new Set<number>();
    for (const r of perNode) {
      for (const v of r.distinct.gaps) spacingValues.add(v);
    }
    const uneven = perNode.filter((r) => r.evenly_spaced === false).length;

    const analysis: SpacingAnalysis = {
      per_node: perNode,
      spacing_values_found: [...spacingValues].sort((a, b) => a - b),
      uneven_nodes: uneven,
    };
    return analysis;
  },
};

/** round to ทศนิยม 1 เพื่อกำจัด float noise ของ Figma แต่ยังจับความต่างที่มีความหมาย */
const r1 = round1;

/** จำนวนคู่ช่องไฟสูงสุดต่อ node ที่ส่งให้โมเดล */
const MAX_PAIRS_PER_NODE = 20;

function distinctSorted(values: number[]): number[] {
  return [...new Set(values.map(r1))].sort((a, b) => a - b);
}

function analyzeNode(index: NodeIndex, n: NodeRecord): SpacingReport {
  const report: SpacingReport = {
    node_id: n.id,
    name: n.name,
    strategy: 'empty',
    distinct: { gaps: [], left: [], right: [], top: [] },
    evenly_spaced: null,
    anomalies: 0,
  };

  // ── โหมด autolayout: เชื่อค่า itemSpacing/padding ของ Figma ได้ ──
  if (n.layoutMode && n.layoutMode !== 'NONE' && n.itemSpacing !== undefined) {
    report.strategy = 'autolayout';
    report.gaps = [r1(n.itemSpacing)];
    if (n.padding) report.padding = n.padding;
    report.distinct = {
      gaps: [r1(n.itemSpacing)],
      left: n.padding ? [r1(n.padding.left)] : [],
      right: n.padding ? [r1(n.padding.right)] : [],
      top: n.padding ? [r1(n.padding.top)] : [],
    };
    report.evenly_spaced = true; // auto layout บังคับช่องไฟเท่ากันในสายเดียวกัน
    return report;
  }

  // ── โหมด bbox: เก็บลูกที่มีพิกัดแล้วคำนวณเอง ──
  if (n.childCount === 0) return report;

  const childBoxes = [...index.nodes.values()]
    .filter((c) => c.parentId === n.id && c.bbox)
    .map((c) => ({ id: c.id, ...c.bbox! }));
  if (childBoxes.length === 0) return report;

  report.strategy = 'bbox';

  // ช่องไฟระหว่างลูกที่อยู่แถว/คอลัมน์เดียวกัน (สูตรร่วมใน geometry.ts)
  const pairs = siblingGaps(childBoxes);
  const gapsV = pairs.filter((p) => p.axis === 'v').map((p) => p.gap);
  const gapsH = pairs.filter((p) => p.axis === 'h').map((p) => p.gap);

  const lefts = childBoxes.map((b) => r1(b.x));
  const rights = childBoxes.map((b) => r1(b.x + b.w));
  const tops = childBoxes.map((b) => r1(b.y));

  report.gaps = gapsV;
  report.gapsH = gapsH;
  // คู่ที่ระบุ id ให้โมเดลอ้างเป็นหลักฐานได้ตรงตัว (จำกัดจำนวนเพื่อประหยัด token)
  report.pairs = pairs.slice(0, MAX_PAIRS_PER_NODE);
  if (pairs.length > MAX_PAIRS_PER_NODE) report.pairs_total = pairs.length;
  report.distinct = {
    gaps: distinctSorted([...gapsV, ...gapsH]),
    left: distinctSorted(lefts),
    right: distinctSorted(rights),
    top: distinctSorted(tops),
  };
  report.evenly_spaced = report.distinct.gaps.length <= 1;

  // anomaly = จำนวน "ระเบียบที่แตกต่าง" — ขอบซ้ายแตกหลายค่า + gap แตกหลายค่า
  report.anomalies =
    Math.max(report.distinct.gaps.length - 1, 0) +
    Math.max(report.distinct.left.length - 1, 0);

  return report;
}
