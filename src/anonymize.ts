import { randomUUID } from 'node:crypto';
import type { FigmaSnapshot, SnapshotNode } from './adapter/node-index.ts';

/**
 * ถอดตัวตนของ Figma snapshot ก่อนส่งให้ LLM ภายนอก (Groq)
 *
 *   1. ถอดทุกกรณี ไม่มีสวิตช์ปิด
 *   2. alias สุ่มทุกครั้ง ห้าม derive จากรหัสนักศึกษา
 *   3. ด่านสุดท้ายคือ assertClean() ซึ่ง GuardedAgentLLM เรียกกับ "ทุก request" ที่ออกไป
 *
 * ข้อจำกัด: ถอดได้เฉพาะข้อความที่ระบบถืออยู่ (ชื่อ node, ตัวอักษรใน text node, ชื่อไฟล์)
 * ถ้านักศึกษาพิมพ์ชื่อตัวเองในรูปภาพ ชื่อนั้นอยู่ในพิกเซลและโค้ดนี้มองไม่เห็น
 * (ถ้าภายหลังใช้ LLM ของภาควิชาที่ข้อมูลไม่ออกนอกคณะ ชั้นนี้อาจไม่จำเป็น)
 */

export type SubmissionIdentity = {
  students: { id: string; name: string; email: string }[];
  groupName?: string;
  /** ชื่อไฟล์/โปรเจกต์ Figma ที่อาจมีชื่อผู้ส่ง */
  fileName?: string;
};

export type AnonymizeResult = {
  snapshot: FigmaSnapshot;
  alias: string;
  /** สตริงที่ห้ามโผล่ใน request ที่ส่งออกเด็ดขาด */
  forbidden: string[];
};

/** สตริงที่สั้นเกินไปทำให้ตรวจ false positive (เช่น ชื่อ "อร") */
const MIN_FORBIDDEN_LENGTH = 3;

export function anonymizeSnapshot(snapshot: FigmaSnapshot, who: SubmissionIdentity): AnonymizeResult {
  const alias = `S-${randomUUID().slice(0, 8)}`;
  const forbidden = collectForbidden(who, snapshot.fileName);

  const scrubNode = (n: SnapshotNode): SnapshotNode => ({
    ...n,
    name: scrub(n.name, forbidden),
    characters: n.characters === undefined ? undefined : scrub(n.characters, forbidden),
    children: n.children?.map(scrubNode),
  });

  return {
    snapshot: {
      ...snapshot,
      // ชื่อไฟล์ Figma เป็นข้อความอิสระที่ติดชื่อเจ้าของได้ → แทนด้วย alias
      fileName: alias,
      document: scrubNode(snapshot.document),
    },
    alias,
    forbidden,
  };
}

/** รวบรวมทุกช่องที่ระบบถืออยู่และระบุตัวตนได้ — เพิ่มช่องใหม่ที่นี่ที่เดียว */
function collectForbidden(who: SubmissionIdentity, snapshotFileName: string): string[] {
  const raw: string[] = [];
  for (const m of who.students) {
    raw.push(m.id, m.name, m.email, m.email.split('@')[0]);
    // นักศึกษามักพิมพ์แค่ชื่อต้น → แตกชื่อ-นามสกุลเป็นคำ ๆ ด้วย
    raw.push(...m.name.split(/\s+/));
  }
  raw.push(who.groupName ?? '', who.fileName ?? '', snapshotFileName);
  return [...new Set(raw.map((x) => x.trim()))].filter((x) => x.length >= MIN_FORBIDDEN_LENGTH);
}

function scrub(text: string, forbidden: string[]): string {
  let out = text;
  for (const f of forbidden) out = out.replaceAll(f, '[ถอดออก]');
  return out;
}

/**
 * ด่านสุดท้ายก่อนออกจากเครื่อง — โยน error แทนคืน false เพราะกฎข้อนี้พังเงียบได้
 * ถ้าเป็นตัวเลือกของคนเรียก สักวันจะไม่มีใครเช็ก
 */
export function assertClean(serialized: string, forbidden: string[]): void {
  const leaked = forbidden.filter((f) => serialized.includes(f));
  if (leaked.length > 0) {
    throw new Error(`request มีข้อมูลระบุตัวตนหลุดออกมา ${leaked.length} รายการ: ${JSON.stringify(leaked)}`);
  }
}
