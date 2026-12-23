import type { Criterion, CriterionScore } from '../../types.ts';
import type { NodeIndex } from '../../main/adapter/node-index.ts';
import { buildNodeIndex, type FigmaSnapshot } from '../../main/adapter/node-index.ts';
import type { CriterionAgentResult, CriterionAgentStatus, EvidenceItem, SubmitVerdict } from './criterion-agent.ts';
import { runCriterionAgent, agentResultToCriterionScore } from './criterion-agent.ts';
import type { AgentLLM } from './llm-client.ts';
import { analyzeSpacingTool } from '../tools/analyze-spacing.ts';
import type { SpacingAnalysis } from '../tools/tool-types.ts';
import { gapsBetween } from '../tools/geometry.ts';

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
  layer: 'agent',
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
export function buildC4SystemPrompt(index: NodeIndex, criterion: Criterion = C4_CRITERION): string {
  const frames = index.frames
    .map((id) => index.nodes.get(id))
    .filter((f): f is NonNullable<typeof f> => !!f)
    .map((f) => `  - ${f.id} "${f.name}" ${f.bbox ? `${f.bbox.w}×${f.bbox.h}` : ''}`);
  const levels = criterion.levels
    .slice()
    .sort((a, b) => b.score - a.score)
    .map((l) => `  ${l.score} = ${l.label} — ${l.anchor}`)
    .join('\n');

  return `คุณเป็นผู้ตรวจเกณฑ์ [C4] Layout, Spacing & Alignment ของงานออกแบบ UX/UI บน Figma

เกณฑ์: ${criterion.name}
ระดับคะแนน 0–3:
${levels}

ข้อมูลภาพรวมของไฟล์: พบหน้าจอ (top-level frames) ทั้งหมด ${index.frames.length} หน้าจอ:
${frames.join('\n')}

ขอบเขต C4: ความสม่ำเสมอของ spacing, padding และ alignment ทั้งแอป (เช่น itemSpacing ที่ใช้ซ้ำ, ขอบซ้าย/ขวาตรงกันข้ามหน้าจอ)

วิธีทำงาน:
1. list_frames ดูหน้าจอทั้งหมด (มีรายการย่อยข้างบนแล้ว)
2. get_children และ analyze_spacing กับหน้าจอ — ส่ง node_ids หลายตัวพร้อมกันเพื่อเทียบข้ามหน้าจอ
3. search_nodes / get_node เมื่อยังไม่ชัดว่าความไม่สม่ำเสมออยู่ที่ไหน
4. วัด spacing ของกลุ่มย่อยภายในหน้าจอด้วย (เช่น แผงซ้าย/ขวา, ฟอร์ม, รายการ) ไม่ใช่แค่ตัวหน้าจอ — ระบบจะไม่รับคำตอบถ้ากลุ่มสำคัญยังไม่ถูกวัด
5. เมื่อหลักฐานพอ ให้สรุปด้วยการเรียก tool submit_result (level, reason, evidence) เท่านั้น ห้ามพิมพ์ JSON เป็นข้อความ

กฎที่ผูกพัน:
- หลักฐานทุกชิ้นต้องมี node_ids ที่ได้จากผล tool ที่เรียกมาก่อนเท่านั้น — ห้ามเดา id ขึ้นเอง
- ทุกค่าในผลลัพธ์ tool เป็นค่า "ของ node id ที่ปรากฏใน object นั้น" เสมอ — เช่น ค่า items_spacing ที่แสดงใน children[] ของ get_children เป็นของ node ลูกตัวนั้น ไม่ใช่ของ parent ที่ถูกเรียก — เมื่ออ้าง evidence ต้องอ้าง node id ของตัวที่เป็นเจ้าของค่านั้นเสมอ
- ใช้ชื่อ property จากชุดที่ระบบตรวจได้เสมอ: itemSpacing (หรือ items_spacing), gaps, padding, alignment, left, right, top, size — ทุกค่าจะถูกเทียบกับ snapshot อีกครั้ง ถ้า property ไม่อยู่ในชุดนี้หลักฐานจะถูกตัดทิ้ง
- observed_values ต้องเป็นค่าที่ tool มอบให้จริง ระบบจะไปเทียบกับ snapshot
- ครอบคลุมทุกหน้าจอให้มากที่สุด อย่าสรุปจากหน้าจอเดียวถ้ามีหลายหน้า และอย่าสรุปจากกลุ่มเพียง 1–2 กลุ่ม
- ถ้าหน้าจอวิเคราะห์ spacing ไม่ได้เลย (เป็นภาพ/ไม่มีพิกัด) ให้บันทึกตรง ๆ ใน reason`
    + '\n/no_think'; // คำสั่งมาตรฐานของ Qwen3 — ปิด thinking mode กัน generate ช่องว่างยาวจนตัด tool call ขาด
}

// ───────────────────── เป้าหมายความละเอียด (coverage) ─────────────────────

/** กลุ่มย่อยที่ควรวัดต่อหน้าจอ / รวมทั้งไฟล์ / สัดส่วนขั้นต่ำที่ต้องวัด */
export const C4_GROUPS_PER_FRAME = 6;
export const C4_GROUPS_TOTAL = 10;
export const C4_MIN_COVERAGE = 0.6;
const GROUP_TYPES = new Set(['FRAME', 'GROUP', 'COMPONENT', 'INSTANCE', 'SECTION']);

/**
 * เลือก "กลุ่ม" ที่ควรวัด spacing: container ภายในหน้าจอ (ไม่นับตัวหน้าจอเอง) ที่มีลูก ≥ 2 และมีพิกัด
 * จัดอันดับต่อหน้าจอด้วยจำนวนลูก (มาก→น้อย, เท่ากันดูที่ id เพื่อให้ผลคงที่) แล้วสลับหน้าจอละตัว
 * ให้ทุกหน้าจอได้โควตา — ถ้าไม่มีกลุ่มย่อยเลย ใช้ตัวหน้าจอเองเป็นเป้าหมาย
 */
export function c4CoverageTargets(index: NodeIndex): { targets: string[]; minRatio: number } {
  const perFrame: string[][] = index.frames.map((frameId) => {
    const groups = [...index.nodes.values()]
      .filter((n) => n.frameId === frameId && n.id !== frameId && GROUP_TYPES.has(n.type) && n.childCount >= 2 && n.bbox)
      .sort((a, b) => b.childCount - a.childCount || a.id.localeCompare(b.id))
      .slice(0, C4_GROUPS_PER_FRAME)
      .map((n) => n.id);
    return groups.length > 0 ? groups : [frameId];
  });
  const targets: string[] = [];
  for (let i = 0; targets.length < C4_GROUPS_TOTAL; i++) {
    let added = false;
    for (const list of perFrame) {
      if (i < list.length && targets.length < C4_GROUPS_TOTAL) {
        targets.push(list[i]);
        added = true;
      }
    }
    if (!added) break;
  }
  return { targets, minRatio: C4_MIN_COVERAGE };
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
    const observedRaw = Array.isArray(item.observed_values) ? (item.observed_values as unknown[]) : undefined;
    const observed = observedRaw?.map(displayValue);
    let verifiedBy: string | undefined = 'ไม่ได้ตรวจ (ไม่มี observed_values)';
    if (observedRaw !== undefined && observedRaw.length > 0) {
      const check = verifyObservedValues(index, nodeIds, property, observedRaw);
      verifiedBy = check.via;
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
      verified_by: verifiedBy,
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

/** ทำชื่อ property เป็นรูปแบบ canonical หนึ่งเดียว — โมเดลเขียนได้หลายแบบเช่น itemSpacing / item_spacing / items spacing / item spacing */
function canonicalProperty(property: string): string {
  return property.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** ค่าที่โมเดลอ้างหนึ่งค่า — owner = node ที่ควรเป็นเจ้าของค่า (จับคู่ตามลำดับเมื่อจำนวนค่าเท่ากับจำนวน node) */
type ClaimedValue = { v: number; owner?: string; key?: string };

/**
 * แตก observed_values เป็นรายค่า — รองรับทั้งตัวเลขตรงๆ และ object เช่น {left:32,right:32}
 * (โมเดลมักส่ง padding เป็น object); string และค่าที่ไม่ใช่ตัวเลขถูกข้าม
 */
function claimedValues(nodeIds: string[], observed: unknown[]): ClaimedValue[] {
  const paired = observed.length === nodeIds.length;
  const out: ClaimedValue[] = [];
  observed.forEach((e, i) => {
    const owner = paired ? nodeIds[i] : undefined;
    if (typeof e === 'number' && Number.isFinite(e)) out.push({ v: e, owner });
    else if (e && typeof e === 'object') {
      for (const [key, v] of Object.entries(e as Record<string, unknown>)) {
        if (typeof v === 'number' && Number.isFinite(v)) out.push({ v, owner, key: canonicalProperty(key) });
      }
    }
  });
  return out;
}

const near = (a: number, b: number): boolean => Math.abs(a - b) <= VALUE_TOLERANCE;

/** แสดงค่าที่อ้างเป็นข้อความอ่านง่าย (object → "left=32, right=32") ใช้ในรายงานและ note */
function displayValue(e: unknown): number | string {
  if (typeof e === 'number' || typeof e === 'string') return e;
  if (e && typeof e === 'object') {
    return Object.entries(e as Record<string, unknown>).map(([k, v]) => `${k}=${String(v)}`).join(', ');
  }
  return String(e);
}

/** ค่า spacing จริงที่ node หนึ่งเป็นเจ้าของ: itemSpacing (auto-layout) หรือช่องไฟระหว่างลูกจากพิกัด */
function spacingValuesOf(index: NodeIndex, id: string): number[] {
  const n = index.nodes.get(id)!;
  if (n.itemSpacing !== undefined && n.layoutMode && n.layoutMode !== 'NONE') return [n.itemSpacing];
  const r = analyzeSpacingTool.execute(index, { node_ids: [id] }) as SpacingAnalysis | { error: string };
  return 'per_node' in r ? r.spacing_values_found : [];
}

/** ค่า padding/แนวขอบจริงของ node หนึ่ง; key = left|right|top|bottom ถ้าโมเดลระบุมา */
function alignmentValuesOf(index: NodeIndex, id: string, key?: string): number[] {
  const n = index.nodes.get(id)!;
  const out: number[] = [];
  if (n.padding) {
    if (key && key in n.padding) out.push(n.padding[key as keyof typeof n.padding]);
    else if (!key) out.push(n.padding.left, n.padding.right, n.padding.top, n.padding.bottom);
  }
  const r = analyzeSpacingTool.execute(index, { node_ids: [id] }) as SpacingAnalysis | { error: string };
  if ('per_node' in r) {
    for (const rep of r.per_node) {
      if (!key || key === 'left') out.push(...rep.distinct.left);
      if (!key || key === 'right') out.push(...rep.distinct.right);
      if (!key || key === 'top') out.push(...rep.distinct.top);
    }
  }
  return out;
}

/**
 * เทียบค่าที่โมเดลอ้างกับค่าจริงจาก snapshot — ใช้การคำนวณของ analyze_spacing ไม่เชื่อคำพูดโมเดล
 *
 * ทุกค่าที่อ้างต้องตรง (ไม่ใช่แค่ค่าใดค่าหนึ่ง) และถ้าจำนวนค่าเท่ากับจำนวน node จะจับคู่ตามลำดับ
 * (ค่าที่ i ต้องเป็นของ node ที่ i) — กันกรณีอ้างค่าของ node อื่นมาปนกัน
 * observed_values เป็น object ได้ เช่น padding {left:32,right:32} (เทียบทีละ key)
 *
 * property ที่ระบบตรวจไม่ได้จะถูกตัดทิ้งเสมอ (เดิม default ยอมรับ
 * ทำให้หลักฐานที่อ้างผิด node เจ้าของค่า เช่น items_spacing ของลูก (2:55) ถูกอ้างเป็นของ parent (2:54) หลุดผ่านไปได้)
 */
function verifyObservedValues(
  index: NodeIndex,
  nodeIds: string[],
  property: string,
  observed: unknown[],
): { ok: boolean; detail?: string; via?: string } {
  const canonical = canonicalProperty(property);
  const claims = claimedValues(nodeIds, observed);
  const shown = claims.length > 0 ? claims.map((c) => (c.key ? `${c.key}=${c.v}` : String(c.v))).join(', ') : '(ว่าง)';

  // ── spacing — ค่าต้องเป็นของ node เจ้าของ: itemSpacing ของ auto layout หรือช่องไฟจากพิกัด (ลูก / ระหว่าง node ที่อ้างเอง)
  if (canonical.includes('spacing') || canonical.includes('gap')) {
    if (claims.length === 0) return { ok: false, detail: `ไม่มีตัวเลขในค่า ${JSON.stringify(observed)} ที่จะเทียบกับ spacing` };
    const pairs = gapsBetween(index, nodeIds);
    const bad: string[] = [];
    const via = new Set<string>();
    for (const c of claims) {
      const owners = c.owner ? [c.owner] : nodeIds;
      const found = new Set<number>();
      for (const id of owners) {
        const own = spacingValuesOf(index, id);
        own.forEach((x) => found.add(x));
        const n = index.nodes.get(id)!;
        const isAuto = n.itemSpacing !== undefined && !!n.layoutMode && n.layoutMode !== 'NONE';
        if (own.some((f) => near(f, c.v))) via.add(isAuto ? 'itemSpacing (auto-layout ใน snapshot)' : 'analyze_spacing (ช่องไฟลูกจากพิกัด)');
      }
      for (const p of pairs) {
        if (!c.owner || p.from === c.owner || p.to === c.owner) {
          found.add(p.gap);
          if (near(p.gap, c.v)) via.add('ช่องไฟระหว่าง node ที่อ้าง (geometry)');
        }
      }
      if (![...found].some((f) => near(f, c.v))) {
        bad.push(`${c.v}${c.owner ? ` (node ${c.owner}: ${[...found].join(', ') || 'ไม่มี'})` : ` (ชุดค่าจริง: ${[...found].join(', ') || 'ไม่มี'})`}`);
      }
    }
    if (bad.length === 0) return { ok: true, via: [...via].join(' + ') };
    return { ok: false, detail: `ค่า ${shown} ไม่ตรงกับค่าที่คำนวณได้จริงของ node ${nodeIds.join(', ')} — ไม่ตรง: ${bad.join('; ')}` };
  }

  // ── alignment / padding — ขอบซ้าย/ขวา/บนที่ต่างกัน + padding ของ auto layout (object เทียบทีละ key)
  if (canonical.includes('align') || canonical.includes('padding') || canonical.includes('left') || canonical.includes('right') || canonical.includes('top')) {
    if (claims.length === 0) return { ok: false, detail: `ไม่มีตัวเลขในค่า ${JSON.stringify(observed)} ที่จะเทียบกับ padding/alignment` };
    const bad: string[] = [];
    for (const c of claims) {
      const owners = c.owner ? [c.owner] : nodeIds;
      const found = new Set<number>();
      for (const id of owners) alignmentValuesOf(index, id, c.key).forEach((x) => found.add(x));
      if (![...found].some((f) => near(f, c.v))) {
        bad.push(`${c.key ? `${c.key}=` : ''}${c.v}${c.owner ? ` (node ${c.owner}: ${[...found].join(', ') || 'ไม่มี'})` : ''}`);
      }
    }
    if (bad.length === 0) return { ok: true, via: 'padding/แนวขอบจาก snapshot (auto-layout + analyze_spacing)' };
    return { ok: false, detail: `ค่า ${shown} ไม่ตรงกับค่าแนว/padding ที่คำนวณได้จริงของ node ${nodeIds.join(', ')} — ไม่ตรง: ${bad.join('; ')}` };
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
      if (parsed.every((v) => Math.abs(v - bbox.w) <= VALUE_TOLERANCE || Math.abs(v - bbox.h) <= VALUE_TOLERANCE)) return { ok: true, via: 'bbox ใน snapshot' };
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
      coverage: c4CoverageTargets,
      maxToolCalls: options.maxToolCalls,
      maxResultChars: options.maxResultChars,
      maxWallMs: options.maxWallMs,
    },
    index,
    llm,
  );
}

// ───────────────────── แปลงผลเข้าท่อหลัก ─────────────────────

/** ตัวห่อเดิมของ C4 — ตัวแปลงจริงอยู่ที่ agentResultToCriterionScore (ใช้กับทุกเกณฑ์) */
export function c4ResultToCriterionScore(result: CriterionAgentResult, index: NodeIndex): CriterionScore {
  return agentResultToCriterionScore(result, index, C4_CRITERION);
}

export type { CriterionAgentResult, CriterionAgentStatus, EvidenceItem };
