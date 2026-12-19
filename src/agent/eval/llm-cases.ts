/**
 * ชุดเคสทดสอบ LLM ของ HWAI (30 เคส) — ไว้เทียบโมเดล: tool call ถูกไหม · JSON valid ไหม · ตอบไทยดีไหม
 * ไม่ใช้ข้อมูลนักศึกษาจริง (id เป็นตัวอย่างรูปแบบ Figma เท่านั้น)
 */
export type EvalKind = 'tool' | 'json' | 'thai';

export type EvalCase = {
  id: string;
  kind: EvalKind;
  prompt: string;
  /** kind=tool: ชื่อ tool ที่ต้องเรียก + ตัวตรวจ argument */
  expectTool?: string;
  checkArgs?: (a: Record<string, unknown>) => boolean;
  /** kind=json: ฟิลด์ที่ต้องมีใน JSON */
  requiredKeys?: string[];
  checkJson?: (j: Record<string, unknown>) => boolean;
};

const SYS_NOTE = 'คุณคือผู้ช่วยตรวจงานออกแบบ UX/UI ใน Figma ใช้ tools ที่ให้เพื่อดูข้อมูลจริงเท่านั้น ห้ามเดา';

const toolCases: EvalCase[] = [
  { id: 'T01', kind: 'tool', prompt: 'ขอรายการหน้าจอทั้งหมดในไฟล์', expectTool: 'list_frames' },
  { id: 'T02', kind: 'tool', prompt: 'มีกี่ frame ระดับบนสุด ช่วยดูหน่อย', expectTool: 'list_frames' },
  { id: 'T03', kind: 'tool', prompt: 'ดูรายละเอียด node id 2:55', expectTool: 'get_node', checkArgs: (a) => a.node_id === '2:55' },
  { id: 'T04', kind: 'tool', prompt: 'node 12:340 มี padding เท่าไหร่ ตรวจด้วย tool', expectTool: 'get_node', checkArgs: (a) => a.node_id === '12:340' },
  { id: 'T05', kind: 'tool', prompt: 'ขอ children ของ 2:54 ลึก 3 ชั้น', expectTool: 'get_children', checkArgs: (a) => a.node_id === '2:54' && Number(a.depth) === 3 },
  { id: 'T06', kind: 'tool', prompt: 'ดูลูกของ node 5:10 (ค่าเริ่มต้นความลึก)', expectTool: 'get_children', checkArgs: (a) => a.node_id === '5:10' },
  { id: 'T07', kind: 'tool', prompt: 'วิเคราะห์ระยะห่างระหว่าง node 2:55, 2:56, 2:57', expectTool: 'analyze_spacing', checkArgs: (a) => Array.isArray(a.node_ids) && a.node_ids.length === 3 && a.node_ids.every((x) => typeof x === 'string') },
  { id: 'T08', kind: 'tool', prompt: 'ตรวจ spacing ของ 3:1 กับ 3:2', expectTool: 'analyze_spacing', checkArgs: (a) => Array.isArray(a.node_ids) && a.node_ids.includes('3:1') && a.node_ids.includes('3:2') },
  { id: 'T09', kind: 'tool', prompt: 'หา node ประเภท TEXT ที่มีคำว่า "เข้าสู่ระบบ"', expectTool: 'search_nodes', checkArgs: (a) => String(a.type).toUpperCase() === 'TEXT' && String(a.text_contains).includes('เข้าสู่ระบบ') },
  { id: 'T10', kind: 'tool', prompt: 'หาปุ่มที่ชื่อมีคำว่า Button ไม่เกิน 10 อัน', expectTool: 'search_nodes', checkArgs: (a) => String(a.name).includes('Button') && Number(a.limit) <= 10 },
  { id: 'T11', kind: 'tool', prompt: 'ค้นหา FRAME ชื่อ Login', expectTool: 'search_nodes', checkArgs: (a) => String(a.type).toUpperCase() === 'FRAME' && /login/i.test(String(a.name)) },
  { id: 'T12', kind: 'tool', prompt: 'ใน frame 1:2 มี TEXT อะไรบ้าง', expectTool: 'search_nodes', checkArgs: (a) => String(a.type).toUpperCase() === 'TEXT' && String(a.frame) === '1:2' },
  { id: 'T13', kind: 'tool', prompt: 'ขอดู node 99:1 และบอก font size', expectTool: 'get_node', checkArgs: (a) => a.node_id === '99:1' },
  { id: 'T14', kind: 'tool', prompt: 'เริ่มตรวจเกณฑ์ C4 (layout) — ขั้นแรกควรดูอะไร', expectTool: 'list_frames' },
  { id: 'T15', kind: 'tool', prompt: 'วัด gap แนวตั้งของรายการ 7:1 7:2 7:3 7:4', expectTool: 'analyze_spacing', checkArgs: (a) => Array.isArray(a.node_ids) && a.node_ids.length === 4 },
];

const jsonCases: EvalCase[] = [
  { id: 'J01', kind: 'json', prompt: 'ตอบเป็น JSON อย่างเดียว: {"level": <0-3>, "reason": "<ไทย>"} โดยระยะห่างทุกจุด 16px สม่ำเสมอ', requiredKeys: ['level', 'reason'], checkJson: (j) => Number.isInteger(j.level) && Number(j.level) >= 0 && Number(j.level) <= 3 },
  { id: 'J02', kind: 'json', prompt: 'ตอบเป็น JSON อย่างเดียว: {"level": <0-3>, "reason": "...", "evidence": [{"node_ids": [...], "property": "...", "observed_values": [...]}]} กรณี padding ซ้าย 8 ขวา 24 ไม่เท่ากัน อ้าง node 2:55', requiredKeys: ['level', 'reason', 'evidence'], checkJson: (j) => Array.isArray(j.evidence) && j.evidence.length >= 1 },
  { id: 'J03', kind: 'json', prompt: 'ตอบ JSON อย่างเดียว ไม่มีข้อความอื่น: {"frames": ["..."], "count": n} จาก frames: Home, Login, Profile', requiredKeys: ['frames', 'count'], checkJson: (j) => j.count === 3 },
  { id: 'J04', kind: 'json', prompt: 'ตอบ JSON: {"needs_human": true|false, "why": "..."} กรณีหลักฐานไม่พอจะให้คะแนน', requiredKeys: ['needs_human', 'why'], checkJson: (j) => j.needs_human === true },
  { id: 'J05', kind: 'json', prompt: 'ตอบ JSON: {"level": n, "reason": "..."} กรณี layout ไม่สม่ำเสมอมาก ช่องไฟต่างกัน 4, 17, 31 px (ระดับ 0-3 ยิ่งดีเลขยิ่งสูง)', requiredKeys: ['level', 'reason'], checkJson: (j) => Number(j.level) <= 1 },
  { id: 'J06', kind: 'json', prompt: 'ตอบ JSON: {"level": n, "reason": "..."} กรณีทุกช่องไฟ 8px ตรงกันหมดและจัดชิดซ้ายเท่ากัน (0-3 ยิ่งดีเลขยิ่งสูง)', requiredKeys: ['level', 'reason'], checkJson: (j) => Number(j.level) >= 2 },
  { id: 'J07', kind: 'json', prompt: 'ตอบ JSON อย่างเดียว: {"a": 1, "b": [1,2], "c": {"d": "ข้อความไทย"}}', requiredKeys: ['a', 'b', 'c'], checkJson: (j) => (j.c as { d?: string })?.d === 'ข้อความไทย' },
  { id: 'J08', kind: 'json', prompt: 'สรุปเป็น JSON {"criterion": "C4", "points": n, "max": 3} ถ้าได้ level 2', requiredKeys: ['criterion', 'points', 'max'], checkJson: (j) => j.criterion === 'C4' && j.points === 2 && j.max === 3 },
  { id: 'J09', kind: 'json', prompt: 'ตอบ JSON {"node_ids": [...], "property": "itemSpacing", "observed_values": [...]} สำหรับ node 2:55 ที่ itemSpacing=12', requiredKeys: ['node_ids', 'property', 'observed_values'], checkJson: (j) => Array.isArray(j.node_ids) && j.node_ids.includes('2:55') && JSON.stringify(j.observed_values).includes('12') },
  { id: 'J10', kind: 'json', prompt: 'ตอบ JSON: {"ok": true|false, "issues": ["..."]} ตรวจประโยค "ปุ่มกดไม่ติด" ว่ามีคำหยาบหรือไม่', requiredKeys: ['ok', 'issues'], checkJson: (j) => typeof j.ok === 'boolean' && Array.isArray(j.issues) },
];

const thaiCases: EvalCase[] = [
  { id: 'H01', kind: 'thai', prompt: 'อธิบายใน 3-5 ประโยคว่าระยะห่างที่สม่ำเสมอ (consistent spacing) สำคัญต่อ UX/UI อย่างไร' },
  { id: 'H02', kind: 'thai', prompt: 'อธิบายใน 3-5 ประโยคว่าการจัดแนว (alignment) ช่วยให้อ่านง่ายขึ้นอย่างไร' },
  { id: 'H03', kind: 'thai', prompt: 'ให้ข้อเสนอแนะ 3-5 ประโยคแก่นักศึกษาที่ padding ในการ์ดไม่เท่ากัน' },
  { id: 'H04', kind: 'thai', prompt: 'สรุป 3-5 ประโยค ว่าทำไมต้องมีหลักฐาน (node id) ประกอบการให้คะแนน' },
  { id: 'H05', kind: 'thai', prompt: 'อธิบาย 3-5 ประโยคว่า auto layout ใน Figma ช่วยเรื่อง spacing อย่างไร' },
];

export const EVAL_SYSTEM_PROMPT = SYS_NOTE;
export const EVAL_CASES: EvalCase[] = [...toolCases, ...jsonCases, ...thaiCases];
