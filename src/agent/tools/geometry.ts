import type { NodeIndex } from '../../main/adapter/node-index.ts';
import { ALIGN_TOLERANCE_PX } from './tool-types.ts';

/**
 * สูตรคำนวณช่องไฟจากกล่อง (bbox) — จุดเดียวที่ใช้ร่วมกันระหว่าง tool (analyze_spacing)
 * และ validator ของเกณฑ์ (verifyObservedValues) เพื่อไม่ให้สองฝั่งคำนวณไม่ตรงกัน
 *
 * กติกา: ช่องไฟระหว่างกล่อง A กับ B นับก็ต่อเมื่อ B อยู่ "ถัดจาก" A ตามแกนนั้น (ไม่ทับกัน
 * เกิน tolerance) และกล่องทั้งสองซ้อนกันในอีกแกน (อยู่แถวเดียวกัน/คอลัมน์เดียวกันจริง ๆ)
 * แต่ละกล่องจับคู่กับเพื่อนบ้านที่ใกล้ที่สุดตามแกนนั้นเพียงตัวเดียว
 */

export type Box = { id: string; x: number; y: number; w: number; h: number };

/** ช่องไฟหนึ่งคู่ — v = แนวตั้ง (from อยู่บน to), h = แนวนอน (from อยู่ซ้าย to) */
export type GapPair = { from: string; to: string; axis: 'v' | 'h'; gap: number };

/** ปัดทศนิยม 1 ตำแหน่ง เพื่อกำจัด float noise ของ Figma */
export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function nearestGaps(boxes: Box[], axis: 'v' | 'h'): GapPair[] {
  const start = (b: Box) => (axis === 'v' ? b.y : b.x);
  const size = (b: Box) => (axis === 'v' ? b.h : b.w);
  const crossStart = (b: Box) => (axis === 'v' ? b.x : b.y);
  const crossSize = (b: Box) => (axis === 'v' ? b.w : b.h);

  const sorted = [...boxes].sort((a, b) => start(a) - start(b) || crossStart(a) - crossStart(b));
  const out: GapPair[] = [];
  for (const a of sorted) {
    let best: { to: Box; gap: number } | undefined;
    for (const b of sorted) {
      if (b === a) continue;
      const gap = start(b) - (start(a) + size(a));
      if (gap <= -ALIGN_TOLERANCE_PX) continue; // ทับกัน หรืออยู่ก่อนหน้า
      const cross =
        Math.min(crossStart(a) + crossSize(a), crossStart(b) + crossSize(b)) - Math.max(crossStart(a), crossStart(b));
      if (cross <= 0) continue; // ไม่ได้อยู่แถว/คอลัมน์เดียวกัน
      if (!best || gap < best.gap) best = { to: b, gap };
    }
    if (best) out.push({ from: a.id, to: best.to.id, axis, gap: round1(best.gap) });
  }
  return out;
}

/** ช่องไฟระหว่างกล่องที่ให้มา ทั้งแนวตั้งและแนวนอน */
export function siblingGaps(boxes: Box[]): GapPair[] {
  return [...nearestGaps(boxes, 'v'), ...nearestGaps(boxes, 'h')];
}

/** ช่องไฟระหว่าง node ตาม id ที่ให้มา (ข้าม node ที่ไม่มี bbox) */
export function gapsBetween(index: NodeIndex, nodeIds: string[]): GapPair[] {
  const boxes: Box[] = [];
  for (const id of nodeIds) {
    const n = index.nodes.get(id);
    if (n?.bbox) boxes.push({ id, ...n.bbox });
  }
  return siblingGaps(boxes);
}
