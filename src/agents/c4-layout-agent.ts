import type { Criterion } from '../types.ts';
import type { NodeIndex, NodeRecord } from '../tool/node-index.ts';
import { nodeDescriptor } from '../tool/node-index.ts';
import { buildNodeIndex, type FigmaSnapshot } from '../tool/node-index.ts';
import type { CriterionAgentResult, CriterionAgentStatus, EvidenceItem, SubmitVerdict } from './criterion-agent.ts';
import { runCriterionAgent } from './criterion-agent.ts';
import type { AgentLLM } from './llm-client.ts';
import { analyzeSpacingTool } from '../tools/analyze-spacing.ts';
import type { SpacingAnalysis } from '../tools/tool-types.ts';

/**
 * ════════════════════════════════════════════════════════════════════
 *  Criterion Agent C4 — Layout, Spacing & Alignment (Agent_Criterion_Guide MVP)
 * ════════════════════════════════════════════════════════════════════
 *
 * Rubric อ้างอิง: materials/rubric/UXUI_Final_Rubric.xlsx (ชีต "Rubric Final", แถว C4)
 *
 *   C4 · Layout, Spacing & Alignment — CLO1, CLO3
 *   น้ำหนัก 10 จากคะแนนเต็ม 75 ของงาน ระดับคะแนน 0–3
 *
 *   ระดับ 3 — ดีมาก: การจัดวาง Layout มีความสมดุล ระยะห่าง (Padding/ItemSpacing)
 *             สม่ำเสมอตรงกันทั่วทั้งแอปพลิเคชัน และใช้ Spatial System อย่างเป็นระบบ
 *   ระดับ 2 — พอใช้: โดยรวม Layout และ Alignment มีความสม่ำเสมอ แต่พบระยะห่างหรือ
 *             Alignment คลาดเคลื่อนเล็กน้อยบางจุด (เช่น Padding ต่างกันเล็กน้อย)
 *   ระดับ 1 — ต้องปรับปรุง: พบความไม่สม่ำเสมอของระยะห่างและการจัดแนวหลายจุด
 *             องค์ประกอบเบียดแน่นหรือโล่งเกินไป ทำให้ UI ดูไม่เป็นระเบียบ
 *   ระดับ 0 — ไม่ผ่าน: ขาดระบบ Layout, Spacing และ Alignment อย่างชัดเจน
 *             องค์ประกอบทับซ้อนหรือกระจัดกระจาย ไม่เป็นระบบ
 */

/** เกณฑ์ C4 ในชนิด Criterion เดียวกับท่อหลัก — anchor ก๊อบตรงจาก UXUI_Final_Rubric.xlsx */
export const C4_CRITERION: Criterion = {
  id: 'C4',
  name: 'Layout, Spacing & Alignment — UI มี alignment, spacing, padding และ layout ที่เป็นระบบและสม่ำเสมอหรือไม่',
  /** น้ำหนักเป็น "คะแนนเต็ม 10 จาก 75" ตามคอลัมน์น้ำหนักของ Excel ไม่ใช่สัดส่วน 1.0 */
  weight: 10,
  /** ระดับคะแนนสูงสุดของสเกล 0–3 (การแปลงเชิงเส้น: level 2 → 2/3×10 ≈ 6.67 คะแนน) */
  max: 3,
  layer: 'llm',
  levels: [
    {
      score: 0,
      label: 'ไม่ผ่าน',
      anchor:
        'ขาดระบบ Layout, Spacing และ Alignment อย่างชัดเจน องค์ประกอบทับซ้อนหรือกระจัดกระจาย ไม่เป็นระบบ',
    },
    {
      score: 1,
      label: 'ต้องปรับปรุง',
      anchor:
        'พบความไม่สม่ำเสมอของระยะห่างและการจัดแนวหลายจุด องค์ประกอบเบียดแน่นหรือโล่งเกินไป ทำให้ UI ดูไม่เป็นระเบียบ',
    },
    {
      score: 2,
      label: 'พอใช้',
      anchor:
        'โดยรวม Layout และ Alignment มีความสม่ำเสมอ แต่พบระยะห่างหรือ Alignment คลาดเคลื่อนเล็กน้อยบางจุด (เช่น Padding ต่างกันเล็กน้อย)',
    },
    {
      score: 3,
      label: 'ดีมาก',
      anchor:
        'การจัดวาง Layout มีความสมดุล ระยะห่าง (Padding/ItemSpacing) สม่ำเสมอตรงกันทั่วทั้งแอปพลิเคชัน และใช้ Spatial System อย่างเป็นระบบ',
    },
  ],
  cloIds: ['CLO1', 'CLO3'],
};

/** คะแนนเต็มรวมของ rubric ทั้งงาน (เชิงเส้น: level/3 × 10 → คะแนนเต็มงาน 75) */
export const C4_FULL_POINTS = 75;
/** คะแนนเต็มของเกณฑ์ C4 (ตามคอลัมน์ "คะแนนเต็ม" ของ Excel) */
export const C4_POINTS = 10;

/** แปลงกำหนด level เป็นคะแนนแบบเชิงเส้น — ต้องให้อาจารย์ยืนยันวิธีแปลงก่อนใช้จริงตาม guide */
export function levelToPoints(level: number): number {
  return Math.round(((level / C4_CRITERION.max) * C4_POINTS) * 100) / 100;
}

// ───────────────────── System Prompt ─────────────────────

/** ประกอบ system prompt ของ C4 — ใส่ overview ของไฟล์ + rubric levels + กฎห้ามอ้าง evidence ปลอม */
export function buildC4SystemPrompt(index: NodeIndex): string {
  const frames = index.frames
    .map((id) => index.nodes.get(id))
    .filter((f): f is NonNullable<typeof f> => !!f)
    .map((f) => `  - ${f.id} "${f.name}" ${f.bbox ? `${f.bbox.w}×${f.bbox.h}` : ''}`);
  const levels = C4_CRITERION.levels
    .slice()
    .sort((a, b) => b.score - a.score)
    .map((l) => `  ${l.score} = ${l.label} — ${l.anchor}`)
    .join('\n');

  return `คุณเป็นผู้ตรวจเกณฑ์ [C4] Layout, Spacing & Alignment ของงานออกแบบ UX/UI บน Figma

เกณฑ์: ${C4_CRITERION.name}
ระดับคะแนน 0–3:
${levels}

ข้อมูลภาพรวมของไฟล์: พบหน้าจอ (top-level frames) ทั้งหมด ${index.frames.length} หน้าจอ:
${frames.join('\n')}

ขอบเขตของ C4: ตรวจความสม่ำเสมอของ spacing (ระยะห่างระหว่างองค์ประกอบ), padding, และ
alignment ว่าเป็นระบบเดียวกันทั้งแอปพลิเคชันหรือไม่ เช่น ค่า itemSpacing ที่ใช้ซ้ำตลอด,
ขอบซ้าย/ขวาที่ตรงกันข้ามหน้าจอ, ระยะห่างไม่เบียดแน่นหรือโล่งเกิน

วิธีทำงาน:
1. ใช้ tool list_frames ดูหน้าจอทั้งหมดก่อน (มีครอบที่ย่อยมาให้แล้ว)
2. ใช้ get_children และ analyze_spacing กับทุกหน้าจอที่สามารถ analyze_spacing ช่วยได้
   — เรียก analyze_spacing ด้วย node_ids หลายตัวพร้อมกันเพื่อเทียบข้ามหน้าจอ
3. ค้นต่อด้วย search_nodes / get_node เมื่อยังไม่ชัดว่าความไม่สม่ำเสมอมีที่ไหน
4. เมื่อหลักฐานเพียงพอ สรุปผลด้วย tool submit_result พร้อม level, reason และ evidence
   (หรือตอบเป็นข้อความ JSON ตามรูปแบบเดียวกันเมื่อระบบขอให้สรุป)

กฎที่ผูกพัน:
- หลักฐานทุกชิ้นต้องมี node_ids ที่ได้จากผล tool ที่เรียกมาก่อนเท่านั้น — ห้ามเดา id ขึ้นเอง
- ทุกค่าในผลลัพธ์ tool เป็นค่า "ของ node id ที่ปรากฏใน object นั้น" เสมอ — เช่น ค่า items_spacing ที่แสดงใน children[] ของ get_children เป็นของ node ลูกตัวนั้น ไม่ใช่ของ parent ที่ถูกเรียก — เมื่ออ้าง evidence ต้องอ้าง node id ของตัวที่เป็นเจ้าของค่านั้นเสมอ
- ใช้ชื่อ property จากชุดที่ระบบตรวจได้เสมอ: itemSpacing (หรือ items_spacing), gaps, padding, alignment, left, right, top, size — ทุกค่าจะถูกเทียบกับ snapshot อีกครั้ง ถ้า property ไม่อยู่ในชุดนี้หลักฐานจะถูกตัดทิ้ง
- observed_values ต้องเป็นค่าที่ tool มอบให้จริง ระบบจะไปเทียบกับ snapshot
- ครอบคลุมทุกหน้าจอให้มากที่สุด อย่าสรุปจากหน้าจอเดียวถ้ามีหลายหน้า
- ถ้าหน้าจอไม่สามารถยัด spacing ได้เลย (เป็นภาพ/ไม่มีพิกัด) ให้บันทึกใน reason อย่างตรงไปตรงมาที่ใช้ประกอบผลตรวจที่จะส่งด้วย submit_result`
    + '\n/no_think'; // คำสั่งมาตรฐานของ Qwen3 — ปิด thinking mode กัน generate ช่องว่างยาวจนตัด tool call ขาด
}

// ───────────────────── Evidence Validation (Phase 4) ─────────────────────

/** จุดต่างที่ยอมรับได้ระหว่างค่าที่โมเดลอ้างกับค่าใน snapshot (px, กลั้น float noise) */
const VALUE_TOLERANCE = 0.6;

/**
 * ตรวจคำตอบสุดท้ายของ C4:
 *   1. level ต้องเป็นจำนวนเต็ม 0–3 ตามระดับที่ rubric นิยาม
 *   2. node_ids ทุกตัวต้องมีอยู่จริงใน snapshot (ไม่ยอมรับหลักฐานที่อ้าง node ผิด)
 *   3. ค่า observed_values ต้องตรงกับที่คำนวณได้จาก snapshot (itemSpacing / gaps / alignment)
 *   4. ถ้าหลักฐานถูกตัดจนหมดและ level > 0 → needs-human
 */
export function validateC4Submit(args: Record<string, unknown>, index: NodeIndex): SubmitVerdict {
  const notes: string[] = [];
  const rejected: SubmitVerdict['evidence_rejected'] = [];

  // ── level ──
  const allowedLevels = C4_CRITERION.levels.map((l) => l.score);
  const level = Number((args as { level?: unknown }).level);
  if (!Number.isInteger(level) || !allowedLevels.includes(level)) {
    return {
      reason: `โมเดลให้ระดับ ${String((args as { level?: unknown }).level)} ซึ่งไม่ใช่ระดับที่ rubric นิยาม (${allowedLevels.join(', ')})`,
      evidence: [],
      evidence_rejected: [],
      needsHuman: true,
      notes: ['invalid-level'],
      status: 'needs-human',
    };
  }

  const reason = typeof (args as { reason?: unknown }).reason === 'string'

    ? ((args as { reason: string }).reason || '').trim()

    : '';
  const finalReason = reason || 'ไม่ระบุเหตุผล';

  // ── evidence ──
  const rawEvidence = Array.isArray((args as { evidence?: unknown }).evidence)
    ? ((args as { evidence: unknown[] }).evidence as Record<string, unknown>[])
    : [];
  const valid: EvidenceItem[] = [];

  for (const item of rawEvidence) {
    const nodeIds = Array.isArray(item.node_ids) ? item.node_ids.map(String) : [];
    const property = typeof item.property === 'string' ? item.property : '';
    if (nodeIds.length === 0 || !property) {
      rejected.push({ item: { node_ids: nodeIds, property, observed_values: item.observed_values as (number | string)[] | undefined, unit: item.unit as string | undefined }, reason: 'โครงสร้างไม่ครบ (node_ids/property ว่าง)' });
      continue;
    }
    const missing = nodeIds.filter((id) => !index.nodes.has(id));
    if (missing.length > 0) {
      rejected.push({ item: { node_ids: nodeIds, property, observed_values: item.observed_values as (number | string)[] | undefined, unit: item.unit as string | undefined }, reason: `อ้าง node id ที่ไม่มีใน snapshot: ${missing.join(', ')}` });
      notes.push(`rejected:${property}`);
      continue;
    }

    // ตรวจค่าที่อ้างกับ snapshot — ถ้าให้ค่ามาต้องให้ตรงค่าที่คำนวณได้
    const observed = Array.isArray(item.observed_values) ? (item.observed_values as (number | string)[]) : undefined;
    if (observed !== undefined && observed.length > 0) {
      const check = verifyObservedValues(index, nodeIds, property, observed);
      if (!check.ok) {
        rejected.push({ item: { node_ids: nodeIds, property, observed_values: observed, unit: item.unit as string | undefined }, reason: `ค่าที่อ้างไม่ตรงกับ snapshot: ${check.detail}` });
        continue;
      }
    }
    valid.push({
      node_ids: nodeIds,
      property,
      observed_values: observed && observed.length > 0 ? observed : undefined,
      unit: typeof item.unit === 'string' ? item.unit : 'px',
    });
  }

  if (valid.length === 0 && level > 0) {
    return {
      level,
      reason: finalReason,
      evidence: [],
      evidence_rejected: rejected,
      needsHuman: true,
      notes: [...notes, 'no-valid-evidence'],
      status: 'needs-human',
    };
  }

  return {
    level,
    reason: finalReason,
    evidence: valid,
    evidence_rejected: rejected,
    needsHuman: false,
    notes,
    status: 'completed',
  };
}

/** คำนวณช่องไฟระหว่าง node ที่อ้างเองแบบเป็นคู่เรียงตาม y (แล้ว x) — ใช้เทียบ evidence ที่อ้าง sibling */
function pairwiseGaps(index: NodeIndex, nodeIds: string[]): number[] {
  const boxes = nodeIds
    .map((id) => index.nodes.get(id))
    .filter((n): n is NonNullable<typeof n> => !!n && !!n.bbox)
    .map((n) => ({ ...n.bbox! }));
  if (boxes.length < 2) return [];
  const out: number[] = [];
  const byY = [...boxes].sort((a, b) => a.y - b.y);
  for (let i = 1; i < byY.length; i++) {
    // นับเฉพาะคู่ที่แนวนอนซ้อนกัน (วัดช่องไฟแนวตั้งได้จริง)
    const overlapX = Math.min(byY[i].x + byY[i].w, byY[i - 1].x + byY[i - 1].w) - Math.max(byY[i].x, byY[i - 1].x);
    if (overlapX > 0) out.push(Math.round((byY[i].y - (byY[i - 1].y + byY[i - 1].h)) * 10) / 10);
  }
  const byX = [...boxes].sort((a, b) => a.x - b.x);
  for (let i = 1; i < byX.length; i++) {
    const overlapY = Math.min(byY[i].y + byY[i].h, byY[i - 1].y + byY[i - 1].h) - Math.max(byY[i].y, byY[i - 1].y);
    if (overlapY > 0) out.push(Math.round((byX[i].x - (byX[i - 1].x + byX[i - 1].w)) * 10) / 10);
  }
  return out;
}

/** ทำชื่อ property เป็นรูปแบบ canonical หนึ่งเดียว — โมเดลเขียนได้หลายแบบเช่น itemSpacing / item_spacing / items spacing / item spacing */
function canonicalProperty(property: string): string {
  return property.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * เทียบค่าที่โมเดลอ้างกับค่าจริงจาก snapshot — ใช้การคำนวณของ analyze_spacing ไม่เชื่อคำพูดโมเดล
 *
 * property ที่ระบบตรวจไม่ได้จะถูกตัดทิ้งเสมอ (​เดิม default ยอมรับ
 * ทำให้หลักฐานที่อ้างผิด node เจ้าของค่า เช่น items_spacing ของลูก (2:55) ถูกอ้างเป็นของ parent (2:54) หลุดผ่านไปได้)
 */
function verifyObservedValues(
  index: NodeIndex,
  nodeIds: string[],
  property: string,
  observed: (number | string)[],
): { ok: boolean; detail?: string } {
  const canonical = canonicalProperty(property);
  const numbers = observed.filter((v): v is number => typeof v === 'number');

  // ── spacing — ครอบคลุมทุกการสะกด (เทียบกับ itemSpacing ดิบของ auto layout ก่อน แล้วตรวจซ้ำจาก bbox)
  if (canonical.includes('spacing') || canonical.includes('gap')) {
    for (const id of nodeIds) {
      const n = index.nodes.get(id)!;
      if (n.itemSpacing !== undefined && n.layoutMode && n.layoutMode !== 'NONE') {
        if (numbers.some((v) => Math.abs(v - n.itemSpacing!) <= VALUE_TOLERANCE)) return { ok: true };
      }
    }
    // อาจอ้างระยะที่คำนวณจาก bbox หรือกลุ่ม sibling แทน — คำนวณซ้ำเป็น truth
    const result = analyzeSpacingTool.execute(index, { node_ids: nodeIds }) as
      | SpacingAnalysis
      | { error: string };
    if (!('per_node' in result)) return { ok: false, detail: 'วิเคราะห์ซ้ำไม่สำเร็จ' };
    const found = new Set(result.spacing_values_found);
    // เผื่อกรณีโมเดลอ้างกลุ่ม sibling (ไม่ใช่ผู้ปกครอง): คำนวณช่องไฟระหว่างตัวที่อ้างเอง
    for (const v of pairwiseGaps(index, nodeIds)) found.add(v);
    for (const v of numbers) {
      // ยอมรับเมื่อค่าที่อ้างมีอยู่ในชุดค่าที่คำนวณได้จริง (tolerance 0.6)
      const hit = [...found].some((f) => Math.abs(f - v) <= VALUE_TOLERANCE);
      if (hit) return { ok: true };
    }
    return { ok: false, detail: `ค่า ${numbers.join(', ') || '(ว่าง)'} ไม่พบในชุดค่าที่คำนวณได้จริง (${[...found].join(', ') || 'ไม่มี'}) ของ node ${nodeIds.join(', ')}` };
  }

  // ── alignment / padding — distinct ขอบซ้าย/ขวา/บน + padding ของ auto layout
  if (canonical.includes('align') || canonical.includes('padding') || canonical.includes('left') || canonical.includes('right') || canonical.includes('top')) {
    const result = analyzeSpacingTool.execute(index, { node_ids: nodeIds }) as
      | SpacingAnalysis
      | { error: string };
    if (!('per_node' in result)) return { ok: false, detail: 'วิเคราะห์ซ้ำไม่สำเร็จ' };
    const found = new Set<number>();
    for (const r of result.per_node) {
      r.distinct.left.forEach((v) => found.add(v));
      r.distinct.right.forEach((v) => found.add(v));
      r.distinct.top.forEach((v) => found.add(v));
    }
    for (const v of numbers) {
      const hit = [...found].some((f) => Math.abs(f - v) <= VALUE_TOLERANCE);
      if (hit) return { ok: true };
    }
    // padding อ้างจาก auto layout ได้ด้วย
    for (const id of nodeIds) {
      const n = index.nodes.get(id)!;
      if (n.padding && numbers.some((v) =>
        Math.abs(v - n.padding!.left) <= VALUE_TOLERANCE ||
        Math.abs(v - n.padding!.right) <= VALUE_TOLERANCE ||
        Math.abs(v - n.padding!.top) <= VALUE_TOLERANCE ||
        Math.abs(v - n.padding!.bottom) <= VALUE_TOLERANCE,
      )) return { ok: true };
    }
    return { ok: false, detail: `ค่า ${numbers.join(', ') || '(ว่าง)'} ไม่พบในค่าแนว/padding ที่คำนวณได้จริงของ node ${nodeIds.join(', ')}` };
  }

  // ── size / bbox — เทียบตัวเลขกับขนาดจริงจาก absoluteBoundingBox ใน snapshot (ทำได้แม้ยังไม่มี itemSpacing)
  if (canonical.includes('size') || canonical.includes('bbox') || canonical.includes('dimension')) {
    const parsed: number[] = [];
    for (const v of observed) {
      if (typeof v === 'number') parsed.push(v);
      else for (const m of String(v).match(/[0-9]+(?:\.[0-9]+)?/g) ?? []) parsed.push(Number(m));
    }
    if (parsed.length === 0) {
      return { ok: false, detail: `ไม่มีตัวเลขในค่า ${JSON.stringify(observed)} ที่จะเทียบกับขนาด node` };
    }
    for (const id of nodeIds) {
      const bbox = index.nodes.get(id)!.bbox;
      if (!bbox) continue;
      if (parsed.every((v) => Math.abs(v - bbox.w) <= VALUE_TOLERANCE || Math.abs(v - bbox.h) <= VALUE_TOLERANCE)) return { ok: true };
    }
    return {
      ok: false,
      detail: `ขนาด ${observed.join(', ')} ไม่ตรงกับ bbox ของ node ${nodeIds.join(', ')} [${nodeIds.map((id) => { const b = index.nodes.get(id)!.bbox; return `${id} = ${b ? `${b.w}×${b.h}` : 'ไม่มีพิกัด'}`; }).join(', ')}]`,
    };
  }

  // ── property ที่ตรวจไม่ได้ → ตัดทิ้งเสมอ ไม่ยอมให้ช่องรั่วหลักฐานปลอม
  return {
    ok: false,
    detail: `property "${property}" ไม่รู้จัก — ตรวจได้เฉพาะ itemSpacing / gaps / padding / alignment / left / right / top / size เท่านั้น`,
  };
}

// ───────────────────── ตัวเข้าใช้งานหลัก ─────────────────────

export type C4AgentOptions = {
  maxToolCalls?: number;
  maxResultChars?: number;
  maxWallMs?: number;
};

/**
 * รัน C4 agent ครบวงจร — ฟังก์ชันเดียวที่ฝั่งเว็บ/CLI เรียก
 *
 *   const index = buildNodeIndex(snapshot);
 *   const result = await runC4LayoutAgent(index, new GroqAgentLLM(apiKey));
 */
export async function runC4LayoutAgent(
  snapshot: FigmaSnapshot,
  llm: AgentLLM,
  options: C4AgentOptions = {},
): Promise<CriterionAgentResult> {
  const index: NodeIndex = buildNodeIndex(snapshot);
  return runCriterionAgent(
    {
      criterionId: C4_CRITERION.id,
      systemPrompt: buildC4SystemPrompt(index),
      validateSubmit: validateC4Submit,
      maxToolCalls: options.maxToolCalls,
      maxResultChars: options.maxResultChars,
      maxWallMs: options.maxWallMs,
    },
    index,
    llm,
  );
}

// ───────────────────── แปลงผลเข้าท่อหลัก ─────────────────────

/**
 * แปลงผลของ CriterionAgentResult เป็น CriterionScore ชนิดเดิมของท่อ grade() —
 * frameId ใช้ node ตัวแรกของหลักฐานที่ validate ผ่าน (ไม่แตก evidence ที่อ้าง node ผิด)
 * ให้เพิ่มท่อหลักเรียกใช้ได้ต่อโดยไม่ต้องแก้ index.html
 */
export function c4ResultToCriterionScore(
  result: CriterionAgentResult,
  index: NodeIndex,
): {
  criterionId: string;
  score: number;
  reason: string;
  evidence: { frameId: string; note: string }[];
  source: 'llm';
  producedBy: string;
  needsHuman: boolean;
} {
  const evidence: { frameId: string; note: string }[] = [];
  for (const ev of result.evidence) {
    // node แรกที่มีอยู่จริง — validation นี้การันตีว่ามีทุกตัว แต่กัน undefined อยู่ดี
    const first = ev.node_ids[0];
    const rec: NodeRecord | undefined = first ? index.nodes.get(first) : undefined;
    evidence.push({
      frameId: rec?.frameId ?? first ?? 'unknown',
      note: `${ev.property}${ev.observed_values ? ` = ${ev.observed_values.join(', ')}${ev.unit ? ` ${ev.unit}` : ''}` : ''} @ node ${ev.node_ids.map((id) => nodeDescriptor(index, id)).join(', ')}`,
    });
  }

  const needsHuman = result.status === 'needs-human' || result.status === 'stopped-limit' || result.status === 'error';

  return {
    criterionId: result.criterion_id,
    score: result.level ?? C4_CRITERION.levels.map((l) => l.score).sort((a, b) => a - b)[0],
    reason: result.reason,
    evidence,
    source: 'llm',
    producedBy: `criterion-agent:${result.produced_by}`,
    needsHuman,
  };
}

export type { CriterionAgentResult, CriterionAgentStatus, EvidenceItem };
