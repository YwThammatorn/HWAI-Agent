/**
 * ชนิดข้อมูลกลางของตัวอย่างนี้
 *
 * ตั้งใจให้ตรงกับ data model ในเอกสาร 01 §5 แต่ตัดให้เหลือเฉพาะที่ท่อการตรวจใช้จริง
 * ของจริงจะมีตารางอีกหลายตัว (Course, Section, Enrollment, ...) ซึ่งไม่เกี่ยวกับที่นี่
 */

// ───────────────────────── rubric ─────────────────────────

/** ใครเป็นคนตัดสินเกณฑ์ข้อนี้ — เป็นการตัดสินใจของอาจารย์ตอนสร้าง rubric ไม่ใช่ของระบบ */
export type Layer = 'rule' | 'llm';

export type RuleSpec =
  | { kind: 'contrast'; min: number }
  | { kind: 'min-font-size'; minPt: number }
  | { kind: 'required-frames'; names: string[] };

export type Level = {
  score: number;
  label: string;
  /** ข้อความยึด (anchor) — เป็นตัวที่ทำให้คะแนนจากคนละครั้งเทียบกันได้ */
  anchor: string;
};

export type Criterion = {
  id: string;
  name: string;
  /** น้ำหนักในคะแนนรวมของชิ้นงาน (รวมกันได้ 1.0) */
  weight: number;
  max: number;
  layer: Layer;
  levels: Level[];
  /** มีเฉพาะเกณฑ์ layer === 'rule' */
  rule?: RuleSpec;
  cloIds: string[];
};

export type Rubric = {
  id: string;
  /** RubricVersion — เปลี่ยนข้อความเกณฑ์เมื่อไร เลขนี้ต้องขยับ ไม่งั้นเทียบข้ามรอบไม่ได้ */
  version: string;
  assignment: string;
  criteria: Criterion[];
};

// ───────────────────────── ผลการตรวจ ─────────────────────────

export type Evidence = {
  /** ชี้กลับไปที่เฟรมไหน เพื่อให้หน้าจอตรวจไฮไลต์ได้ */
  frameId: string;
  note: string;
};

export type CriterionScore = {
  criterionId: string;
  score: number;
  reason: string;
  evidence: Evidence[];
  /** ใครให้คะแนนนี้ — ค่านี้คือหัวใจของการสืบย้อนตาม TABEE 1.7 */
  source: 'rule' | 'llm' | 'instructor';
  /** ชื่อโมเดล/กฎที่ใช้ เก็บไว้เพื่อให้รู้ว่าคะแนนนี้มาจากระบบเวอร์ชันไหน */
  producedBy: string;
  /** agent ตรวจไม่ได้/หลักฐานไม่พอ/ยังไม่มี agent ของเกณฑ์นี้ → ต้องให้อาจารย์ตรวจเอง (ไม่นับในคะแนนรวม) */
  needsHuman?: boolean;
  /** สถานะจาก criterion agent เช่น completed / needs-human / stopped-limit / error / no-agent */
  agentStatus?: string;
  /** จำนวนหลักฐานที่ถูกตัดทิ้งเพราะ validate ไม่ผ่าน — เก็บไว้ audit */
  evidenceRejected?: string[];
};

export type TraceEntry = {
  at: string;
  step: string;
  detail: string;
};

export type GradingRecord = {
  submissionId: string;
  rubricId: string;
  rubricVersion: string;
  alias: string;
  /** ชื่อไฟล์ต้นฉบับ — ใช้จับคู่กับ ground truth */
  fileName?: string;
  /** รหัสนักศึกษา (คนแรก) — ใช้จับคู่กับ ground truth */
  studentId?: string;
  /** ชื่อนักศึกษา (คนแรก) — ใช้จับคู่กับ ground truth */
  studentName?: string;
  scores: CriterionScore[];
  weightedTotal: number;
  /** ยังไม่ใช่คะแนนที่นักศึกษาเห็น — ต้องผ่านการยืนยันของอาจารย์ก่อน */
  status: 'awaiting-instructor';
  trace: TraceEntry[];
  /** บันทึกการเรียก tool ของ agent ทุกเกณฑ์ — ใช้สืบย้อนว่าคะแนนมาจากหลักฐานอะไร */
  toolCalls?: { criterionId: string; tool: string; args: Record<string, unknown>; resultChars: number; at: string }[];
  /** จำนวนเกณฑ์ที่ agent ให้คะแนนได้ / ทั้งหมด — weightedTotal คิดจากเกณฑ์ที่ให้คะแนนได้เท่านั้น */
  gradedCriteria?: { graded: number; total: number };
};
