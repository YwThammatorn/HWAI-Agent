import type { Criterion, Layer, Rubric } from '../../types.ts';

/**
 * แปลง CSV rubric → Rubric object
 *
 * รูปแบบ CSV ที่รองรับ (8 คอลัมน์บังคับ + layer เป็นตัวเลือก):
 *
 *   criterion_id,criterion_name,weight,max,layer,cloIds,level_score,level_label,level_anchor
 *   C4,Layout Spacing & Alignment,0.5,3,agent,CLO1;CLO3,0,ไม่ผ่าน,ขาดระบบ Layout อย่างชัดเจน
 *   C4,Layout Spacing & Alignment,0.5,3,agent,CLO1;CLO3,3,ดีมาก,ระยะห่างสม่ำเสมอทั่วทั้งแอป
 *
 * เกณฑ์เดียวกันมีหลายแถว (คนละ level_score)
 * layer (ไม่ใส่ = agent):
 *   - agent = ให้ criterion agent ตรวจด้วย tools (ค่าเก่า "llm" ยังรับเป็นชื่อเดิมของ agent)
 *   - human = ให้อาจารย์ตรวจเองเท่านั้น (ไม่เรียก agent, ไม่นับในคะแนนรวม)
 * คอลัมน์เก่า rule_kind / rule_param (pipeline แบบตรวจด้วยโค้ดล้วน) ถูกยกเลิกแล้ว — ถ้ามีมาใน CSV จะถูกข้าม
 * cloIds คั่นด้วย semicolon (CLO1;CLO2)
 */

type CsvRow = {
  criterion_id: string;
  criterion_name: string;
  weight: string;
  max: string;
  layer: string;
  cloIds: string;
  level_score: string;
  level_label: string;
  level_anchor: string;
};

/**
 * คอลัมน์ที่ต้องมี — layer เป็นตัวเลือก (ไม่มี = ทุกเกณฑ์เป็น 'agent')
 */
const EXPECTED_HEADERS = [
  'criterion_id',
  'criterion_name',
  'weight',
  'max',
  'cloIds',
  'level_score',
  'level_label',
  'level_anchor',
];

/**
 * คอลัมน์ cloIds รองรับหลายชื่อ header เพื่อความยืดหยุ่น
 * เพราะผู้ใช้อาจตั้งชื่อต่างกัน เช่น cloIds, clo_ids, CLOs, CLO, clos
 */
const CLO_HEADER_ALIASES = ['cloids', 'clo_ids', 'clos', 'clo', 'clo_id'];

export function parseCsvRubric(csvText: string, assignment = 'Assignment'): Rubric {
  // อ่านทั้งก้อนด้วย parser ที่รู้จักเครื่องหมายคำพูด — anchor ที่ขึ้นบรรทัดใหม่ในเครื่องหมายคำพูด (เช่น จาก Excel) ต้องไม่ถูกตัดเป็นหลายแถว
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) {
    throw new Error('CSV rubric ต้องมีอย่างน้อย 1 header row + 1 data row');
  }

  const headers = rows[0];
  validateHeaders(headers);

  const headerIdx = Object.fromEntries(headers.map((h, i) => [h.toLowerCase().trim(), i])) as Record<string, number>;
  const cell = (cols: string[], name: string): string => {
    const i = headerIdx[name];
    return i === undefined ? '' : (cols[i] ?? '').trim();
  };

  // หา index ของคอลัมน์ cloIds (รองรับหลายชื่อ)
  const cloColName = Object.keys(headerIdx).find((h) => CLO_HEADER_ALIASES.includes(h));
  if (!cloColName) {
    throw new Error('ไม่พบคอลัมน์ cloIds');
  }
  headerIdx.cloIds = headerIdx[cloColName];

  // รวมแถวที่ criterion_id เดียวกัน
  const criterionMap = new Map<string, { meta: Omit<CsvRow, 'level_score' | 'level_label' | 'level_anchor'>; levels: { score: number; label: string; anchor: string }[] }>();

  for (let i = 1; i < rows.length; i++) {
    const cols = rows[i];
    if (cols.length < headers.length) {
      throw new Error(`แถวที่ ${i + 1} มีคอลัมน์ไม่ครบ (คาด ${headers.length}, ได้ ${cols.length}) — ถ้าข้อความมีขึ้นบรรทัดใหม่หรือเครื่องหมายจุลภาค ให้ครอบช่องนั้นด้วยเครื่องหมายคำพูด "..."`);
    }

    const row: CsvRow = {
      criterion_id: cell(cols, 'criterion_id'),
      criterion_name: cell(cols, 'criterion_name'),
      weight: cell(cols, 'weight'),
      max: cell(cols, 'max'),
      layer: cell(cols, 'layer') || 'agent',
      cloIds: (cols[headerIdx.cloIds] || '').trim(),
      level_score: cell(cols, 'level_score'),
      level_label: cell(cols, 'level_label'),
      level_anchor: cell(cols, 'level_anchor'),
    };

    if (!row.criterion_id) throw new Error(`แถวที่ ${i + 1}: criterion_id ว่าง`);

    const existing = criterionMap.get(row.criterion_id);
    const level = {
      score: Number(row.level_score),
      label: row.level_label,
      anchor: row.level_anchor,
    };

    if (existing) {
      existing.levels.push(level);
    } else {
      criterionMap.set(row.criterion_id, {
        meta: {
          criterion_id: row.criterion_id,
          criterion_name: row.criterion_name,
          weight: row.weight,
          max: row.max,
          layer: row.layer,
          cloIds: row.cloIds,
        },
        levels: [level],
      });
    }
  }

  const criteria: Criterion[] = [];
  for (const [, entry] of criterionMap) {
    const m = entry.meta;
    const layer = parseLayer(m.criterion_id, m.layer);

    const criterion: Criterion = {
      id: m.criterion_id,
      name: m.criterion_name,
      weight: Number(m.weight),
      max: Number(m.max),
      layer,
      levels: entry.levels.sort((a, b) => a.score - b.score),
      cloIds: m.cloIds
        ? m.cloIds
            .split(/[;,]/)
            .map((s) => s.trim())
            .filter(Boolean)
        : [],
    };

    criteria.push(criterion);
  }

  // ตรวจสอบน้ำหนัก
  const totalWeight = criteria.reduce((sum, c) => sum + c.weight, 0);
  if (Math.abs(totalWeight - 1.0) > 0.01) {
    throw new Error(`น้ำหนักรวมต้องเท่ากับ 1.0 (ได้ ${totalWeight.toFixed(2)})`);
  }

  return {
    id: `rubric-${Date.now()}`,
    version: `csv-${new Date().toISOString().slice(0, 10)}`,
    assignment,
    criteria,
  };
}

/** layer: agent | human — "llm" คือชื่อเดิมของ agent (รับไว้เพื่อ CSV เก่า), "rule" ถูกยกเลิกแล้ว */
function parseLayer(criterionId: string, raw: string): Layer {
  const v = raw.toLowerCase();
  if (v === 'agent' || v === 'llm') return 'agent';
  if (v === 'human') return 'human';
  if (v === 'rule') {
    throw new Error(`เกณฑ์ ${criterionId}: layer "rule" (ตรวจด้วยโค้ดล้วน) ถูกยกเลิกแล้ว — ใช้ "agent" หรือ "human"`);
  }
  throw new Error(`เกณฑ์ ${criterionId}: layer ต้องเป็น "agent" หรือ "human" (ได้ "${raw}")`);
}

/** แยก CSV ทั้งก้อนเป็นแถว/ช่อง — รองรับ "..." ที่มี , หรือขึ้นบรรทัดใหม่ และ "" แทนเครื่องหมายคำพูด */
function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let current = '';
  let inQuotes = false;
  const src = text.replace(/^\uFEFF/, '');

  const endRow = () => {
    row.push(current);
    current = '';
    // ข้ามแถวว่าง
    if (!(row.length === 1 && row[0].trim() === '')) rows.push(row);
    row = [];
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(current);
      current = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      endRow();
    } else {
      current += ch;
    }
  }
  if (current !== '' || row.length > 0) endRow();
  return rows;
}

function validateHeaders(headers: string[]): void {
  const normalized = headers.map((h) => h.trim().toLowerCase());
  for (const expected of EXPECTED_HEADERS) {
    if (expected === 'cloIds') {
      // คอลัมน์ cloIds รองรับหลายชื่อ
      const found = normalized.some((h) => CLO_HEADER_ALIASES.includes(h));
      if (!found) {
        throw new Error(
          `CSV ขาดคอลัมน์ "cloIds" — หัวตารางต้องมีคอลัมน์ cloIds (รองรับ: ${CLO_HEADER_ALIASES.join(', ')})`
        );
      }
    } else if (!normalized.includes(expected)) {
      throw new Error(`CSV ขาดคอลัมน์ "${expected}" — หัวตารางต้องเป็น: ${EXPECTED_HEADERS.join(', ')}`);
    }
  }
}
