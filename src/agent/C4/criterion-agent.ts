import type { NodeIndex, NodeRecord } from '../../main/adapter/node-index.ts';
import { nodeDescriptor } from '../../main/adapter/node-index.ts';
import type { Criterion, CriterionScore } from '../../types.ts';
import type { AgentTool } from '../tools/index.ts';
import { CRITERION_AGENT_TOOLS, TOOLS_BY_NAME } from '../tools/index.ts';
import type { AgentChatMessage, AgentLLM, ToolChoice } from './llm-client.ts';

/**
 * ════════════════════════════════════════════════════════════════════
 *  Phase 3 — Criterion Agent (Tool-Calling Loop)
 *  (Agent_Criterion_Guide §Phase 3)
 * ════════════════════════════════════════════════════════════════════
 *
 * วงจรที่โมเดลทำเอง (ไม่กำหนดลำดับการค้นหาแบบตายตัว):
 *
 *   Agent ตีความ Rubric → เลือก Tool (เช่น get_children) → วิเคราะห์ผล
 *   → ค้นต่อเมื่อหลักฐานยังไม่เพียงพอ → คืนผลตรวจ (Level + Reason + Evidence)
 *
 * เงื่อนไขหยุด (กันค้นหาไปเรื่อย ๆ):
 *   - จำนวน Tool Calls สูงสุด (maxToolCalls)
 *   - งบ “ปริมาณข้อมูลที่ไหลเข้าโมเดล” (maxResultChars)
 *   - ระยะเวลาทั้งหมด (maxWallMs)
 * เมื่อหมดงบ ระบบบังคับให้โมเดลตอบสุดท้ายทันที (ไม่ให้ tools แล้วรอ JSON)
 *
 * คำตอบสุดท้าย:
 *   - รอบปกติ: ต้องเรียก tool `submit_result` เท่านั้น (ข้อความล้วนไม่ถูกรับ)
 *   - รอบที่ระบบบังคับสรุป (หมดงบ): รับ JSON ในข้อความตอบได้ รูปแบบเดียวกับ submit_result
 * ทุกทางผ่าน validateSubmit ของเกณฑ์เหมือนกัน ไม่มีทางลัดเลี่ยงการ validate
 *
 * ความละเอียด: เกณฑ์ระบุ coverage() ได้ — ถ้า node เป้าหมายถูกวัดไม่ถึงสัดส่วนที่กำหนด
 * และงบยังเหลือ จะปฏิเสธคำตอบ (สูงสุด 2 ครั้ง) พร้อมบอก node ที่เหลือ
 */

// ───────────────────── ชนิดผลลัพธ์ (ตาม guide §Phase 4) ─────────────────────

export type EvidenceItem = {
  /** node id จริงจาก Figma — ต้อง validate ว่ามีอยู่ใน snapshot */
  node_ids: string[];
  /** property ที่อ้าง เช่น itemSpacing, padding, gaps, alignment */
  property: string;
  observed_values?: (number | string)[];
  unit?: string;
  /** validator ตรวจค่านี้กับอะไร (เช่น itemSpacing ใน snapshot / analyze_spacing) — เพื่อ audit ย้อนหลัง */
  verified_by?: string;
};

export type CriterionAgentStatus =
  | 'completed'
  | 'needs-human'     // หลักฐานที่อ้างไม่ถูกต้อง / ไม่พอ → ให้อาจารย์ตรวจเอง
  | 'stopped-limit'   // หมดงบ tool calls ก่อนได้คำตอบ
  | 'error';

export type CriterionAgentResult = {
  criterion_id: string;
  level?: number;
  reason: string;
  /** evidence ที่ผ่านการ validate แล้ว (node id มีจริง + ค่าตรง snapshot) */
  evidence: EvidenceItem[];
  /** ตัวที่ถูกตัดทิ้งเพราะ validate ไม่ผ่าน — เก็บเพื่อ audit */
  evidence_rejected: { item: EvidenceItem; reason: string }[];
  coverage: { frames_total: number; frames_inspected: number };
  status: CriterionAgentStatus;
  produced_by: string;
  /** บันทึก tool calls — ใช้สืบย้อนหลัง (audit trail) */
  tool_calls: { tool: string; args: Record<string, unknown>; result_chars: number; at: string }[];
  notes?: string[];
};

/** คำตัดสินจากตัว validate ของแต่ละเกณฑ์ — เกณฑ์อื่น (ต่างจาก C4) ใช้ตรรกะต่างกันได้ */
export type SubmitVerdict = {
  level?: number;
  reason: string;
  evidence: EvidenceItem[];
  evidence_rejected?: { item: EvidenceItem; reason: string }[];
  needsHuman: boolean;
  /** จุดบกพร่องที่ต้องนำไปแสดงใน notes */
  notes?: string[];
  /** บังคับสถานะ — ปล่อยว่างให้ agent ตัดสินจาก needsHuman */
  status?: CriterionAgentStatus;
};

export type CriterionAgentConfig = {
  criterionId: string;
  systemPrompt: string;
  /**
   * validate คำตอบสุดท้าย — ต้องตรวจอย่างน้อย:
   * level อยู่ในช่วงที่ rubric นิยาม, evidence ที่อ้าง node ต้องมีจริงใน index
   * ค่าที่อ้างต้องตรงกับ snapshot (ไม่ยอมรับหลักฐานปลอม)
   */
  validateSubmit(args: Record<string, unknown>, index: NodeIndex): SubmitVerdict;
  maxToolCalls?: number;
  maxResultChars?: number;
  maxWallMs?: number;
  /**
   * เกณฑ์ความละเอียดของการตรวจ (ไม่บังคับ) — โค้ดกำหนด node ที่ควรถูกวัดด้วย analyze_spacing
   * ถ้าวัดไม่ถึง minRatio และงบยังเหลือ จะไม่รับคำตอบ แล้วบอกโมเดลว่าเหลือ node ไหน
   */
  coverage?: (index: NodeIndex) => { targets: string[]; minRatio: number };
};

/** จำนวนครั้งสูงสุดที่ปฏิเสธคำตอบเพราะตรวจไม่ละเอียดพอ — กันวนไม่รู้จบ */
const MAX_COVERAGE_REJECTIONS = 2;

/** ชื่อ tool ที่ใช้ส่งคำตอบสุดท้าย — ประกอบในตัว agent ไม่ให้เกณฑ์เขียนเอง */
export const SUBMIT_RESULT = 'submit_result' as const;

export const SUBMIT_RESULT_TOOL: AgentTool = {
  name: SUBMIT_RESULT,
  description:
    'ส่งผลการตรวจสุดท้ายของเกณฑ์ — ต้องเรียกหลังจากที่หลักฐานเพียงพอแล้ว ' +
    'node_ids ทุกตัวใน evidence ต้องได้จากผล tool ที่เรียกมาก่อนเท่านั้น (ห้ามเดา id)',
  parameters: {
    type: 'object',
    properties: {
      level: { type: 'number', description: 'ระดับคะแนนตาม rubric 0 ถึง 3' },
      reason: { type: 'string', description: 'เหตุผลประกอบตามภาษาของ rubric' },
      evidence: {
        type: 'array',
        description: 'หลักฐานอย่างน้อย 1 ชิ้น (ส่งว่างได้เมื่อให้ระดับ 0 และตรวจไม่เห็นระบบ)',
        items: {
          type: 'object',
          properties: {
            node_ids: { type: 'array', items: { type: 'string' } },
            property: { type: 'string' },
            observed_values: {
              type: 'array',
              description: 'ค่าที่พบจาก tool เท่านั้น — ต้องพอดีกับค่าจริงใน snapshot',
            },
            unit: { type: 'string' },
          },
          required: ['node_ids', 'property'],
        },
      },
    },
    required: ['level', 'reason', 'evidence'],
  },
  execute(): unknown {
    // loop จะดัก call นี้ก่อน execute จึงไม่ควรถูกเรียกมาที่นี่
    return { error: `${SUBMIT_RESULT} จัดการใน agent loop โดยตรง` };
  },
};

// ───────────────────── Agent Loop ─────────────────────

export async function runCriterionAgent(
  config: CriterionAgentConfig,
  index: NodeIndex,
  llm: AgentLLM,
): Promise<CriterionAgentResult> {
  const maxToolCalls = config.maxToolCalls ?? 8;
  const maxResultChars = config.maxResultChars ?? 15_000;
  const maxWallMs = config.maxWallMs ?? 180_000;
  const startedAt = Date.now();

  const toolCalls: CriterionAgentResult['tool_calls'] = [];
  const framesTouched = new Set<string>();
  /** node ที่โมเดลสั่งวัดด้วย analyze_spacing แล้ว */
  const measured = new Set<string>();
  let coverageRejections = 0;

  /** กันบริบทบวมเกิน rate limit ของโฮสต์โมเดล — ดู compactHistory ด้านล่าง */
  const HISTORY_CHAR_LIMIT = 6000;

  /** เก็บว่า tool calls ที่ทำไป "แตะ" หน้าจอไหนบ้าง — ใช้ทำ coverage */
  const observeIds = (...ids: unknown[]) => {
    for (const id of ids) {
      if (typeof id === 'string' && index.nodes.has(id)) {
        const f = index.frameOf.get(id);
        if (f) framesTouched.add(f);
      } else if (Array.isArray(id)) {
        observeIds(...id);
      }
    }
  };

  /** สรุปผลลงทะเบียนเมื่อได้ args (ไม่ว่ามาจาก tool call หรือ content JSON) */
  const acceptSubmit = (
    args: Record<string, unknown>,
    status?: CriterionAgentStatus,
  ): CriterionAgentResult => {
    observeIds(...fieldValues(args.evidence));
    const verdict = config.validateSubmit(args, index);
    return {
      criterion_id: config.criterionId,
      level: verdict.level,
      reason: verdict.reason,
      evidence: verdict.evidence,
      evidence_rejected: verdict.evidence_rejected ?? [],
      coverage: {
        frames_total: index.frames.length,
        frames_inspected: framesTouched.size,
      },
      status: status ?? (verdict.needsHuman ? 'needs-human' : 'completed'),
      produced_by: llm.name,
      tool_calls: toolCalls,
      notes: verdict.notes,
    };
  };

  /** node เป้าหมายที่ยังไม่ได้วัด ถ้าตรวจยังไม่ละเอียดพอ (ว่าง = พอแล้ว/ไม่มีเกณฑ์) */
  const coverageShortfall = (): string[] => {
    if (!config.coverage) return [];
    const { targets, minRatio } = config.coverage(index);
    if (targets.length === 0) return [];
    const need = Math.ceil(targets.length * minRatio);
    const done = targets.filter((id) => measured.has(id)).length;
    return done >= need ? [] : targets.filter((id) => !measured.has(id));
  };
  const coverageNote = (left: string[]): string =>
    `ยังไม่รับคำตอบ — วัด spacing ของกลุ่มย่อยยังไม่ครบตามเกณฑ์ ให้เรียก analyze_spacing กับ node_ids เหล่านี้ (ส่งพร้อมกันในครั้งเดียว) ` +
    `แล้วค่อยสรุปด้วย ${SUBMIT_RESULT}: ${left.join(', ')}`;

  let resultChars = 0;
  let forcedSubmitTurn = false;
  let plainTurns = 0;
  const messages: AgentChatMessage[] = [
    { role: 'system', content: config.systemPrompt },
    {
      role: 'user',
      content:
        `ตรวจเกณฑ์ "${config.criterionId}" ของชิ้นงานนี้ — ค้นหาหลักฐานด้วย tools ` +
        `ที่ได้รับอนุญาต แล้วสรุปด้วย ${SUBMIT_RESULT}`,
    },
  ];

  const budgetNote =
    `งบการสืบค้นหมดแล้ว — ตอบสุดท้ายตอนนี้เป็น "ข้อความ JSON เท่านั้น" (ไม่ต้องเรียก tool อีก) ` +
    `ตามรูปแบบ: {"level": 0-3, "reason": "...", "evidence": [{"node_ids": ["..."], ` +
    `"property": "...", "observed_values": [...] }]} — ใช้หลักฐานจากผล tool ที่เห็นมาก่อนหน้าเท่านั้น`;

  try {
    // ── วงจร: โมเดลเลือก tool เองจนกว่าจะ submit ──
    for (;;) {
      if (Date.now() - startedAt > maxWallMs) {
        return stopped(['หมดเวลาก่อนที่โมเดลจะสรุปผล']);
      }

      const outOfBudget = toolCalls.length >= maxToolCalls || resultChars >= maxResultChars;
      // รอบบังคับ: ไม่ให้ tools → โมเดลต้องตอบด้วยข้อความ JSON เท่านั้น
      const availableTools = forcedSubmitTurn ? [] : [...CRITERION_AGENT_TOOLS, SUBMIT_RESULT_TOOL];
      const toolChoice: ToolChoice = forcedSubmitTurn
        ? { type: 'function', function: { name: SUBMIT_RESULT } } // ไม่เกิดผล (ไม่มี tools) — ปล่อยเผื่อ code path
        : 'auto';

      compactHistory(messages, HISTORY_CHAR_LIMIT);
      const turn = await llm.chat(messages, availableTools, forcedSubmitTurn ? 'auto' : toolChoice);

      // ── 1. submit_result (tool call) → ตรวจ + จบ ──
      const submitCall = turn.tool_calls.find((c) => c.name === SUBMIT_RESULT);
      if (submitCall) {
        let args: Record<string, unknown>;
        try {
          args = JSON.parse(submitCall.arguments || '{}') as Record<string, unknown>;
        } catch {
          messages.push(
            {
              role: 'assistant',
              content: turn.content,
              tool_calls: [{ type: 'function', id: submitCall.id, function: { name: submitCall.name, arguments: submitCall.arguments } }],
            },
            { role: 'user', content: `อาร์กิวเมนต์ของ ${SUBMIT_RESULT} ไม่ใช่ JSON ที่อ่านได้ — เรียกใหม่อีกครั้ง` },
          );
          if (forcedSubmitTurn) return stopped(['โมเดลส่งคำตอบสุดท้ายผิดโครง']);
          if (outOfBudget) {
            messages.push({ role: 'user', content: budgetNote });
            forcedSubmitTurn = true;
          }
          continue;
        }
        const left = forcedSubmitTurn || outOfBudget ? [] : coverageShortfall();
        if (left.length > 0 && coverageRejections < MAX_COVERAGE_REJECTIONS) {
          coverageRejections++;
          messages.push(
            {
              role: 'assistant',
              content: turn.content,
              tool_calls: [{ type: 'function', id: submitCall.id, function: { name: submitCall.name, arguments: submitCall.arguments } }],
            },
            { role: 'tool', tool_call_id: submitCall.id, content: JSON.stringify({ accepted: false, error: coverageNote(left) }) },
          );
          continue;
        }
        return acceptSubmit(args);
      }

      // ── 2. ตอบเป็นข้อความ — พยายามอ่าน JSON คำตอบสุดท้าย ──
      if (turn.tool_calls.length === 0) {
        // JSON ในข้อความรับเป็นคำตอบสุดท้ายเฉพาะรอบที่ระบบบังคับสรุป (หมดงบ) — รอบปกติต้องจบด้วย submit_result
        const parsed = (forcedSubmitTurn || outOfBudget) && turn.content ? extractJsonObject(turn.content) : null;
        if (parsed && (parsed.level !== undefined || parsed.evidence !== undefined)) {
          return acceptSubmit(parsed);
        }

        plainTurns++;
        if (plainTurns >= 3) {
          return stopped([budgetNote, 'โมเดลไม่ยอมสรุปผลแม้บังคับ']);
        }
        messages.push({ role: 'assistant', content: turn.content });
        messages.push({
          role: 'user',
          content: forcedSubmitTurn
            ? `${budgetNote} — ตอบหน้านี้เลย`
            : `ห้ามตอบเป็นข้อความ — ถ้ายังต้องการหลักฐานให้เรียก tool ค้นหา ถ้าหลักฐานพอแล้วให้สรุปด้วยการเรียก tool ${SUBMIT_RESULT} เท่านั้น`,
        });
        forcedSubmitTurn = forcedSubmitTurn || outOfBudget;
        continue;
      }

      // ── 3. เรียก tool อื่น ──
      if (forcedSubmitTurn) {
        // โมเดลฝืนเรียก tool อื่นแม้ถูกบังคับให้สรุปผลแล้ว — หยุดกันวนไม่รู้จบ
        return stopped([budgetNote, 'โมเดลฝืนเรียก tool อื่นแม้ถูกบังคับให้สรุปผล']);
      }
      if (outOfBudget) {
        messages.push({ role: 'user', content: budgetNote });
        forcedSubmitTurn = true;
        continue;
      }

      const assistantMsg: AgentChatMessage = {
        role: 'assistant',
        content: turn.content,
        tool_calls: turn.tool_calls.map((c) => ({ type: 'function' as const, id: c.id, function: { name: c.name, arguments: c.arguments } })),
      };
      messages.push(assistantMsg);

      for (const call of turn.tool_calls) {
        const tool = TOOLS_BY_NAME.get(call.name);
        let payload: unknown;
        if (!tool) {
          payload = { error: `ไม่รู้จัก tool "${call.name}" — เลือกจาก tools ที่ได้รับอนุญาต` };
        } else {
          let args: Record<string, unknown>;
          try {
            args = JSON.parse(call.arguments || '{}') as Record<string, unknown>;
          } catch {
            payload = { error: 'arguments ไม่ใช่ JSON ที่อ่านได้' };
            args = {};
          }
          observeIds(...Object.values(args));
          if (call.name === 'analyze_spacing' && Array.isArray(args.node_ids)) {
            for (const id of args.node_ids) measured.add(String(id));
          }
          payload = tool.execute(index, args);
          resultChars += JSON.stringify(payload ?? {}).length;
        }
        toolCalls.push({
          tool: call.name,
          args: safeParse(call.arguments),
          result_chars: JSON.stringify(payload ?? {}).length,
          at: new Date().toISOString(),
        });
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(payload ?? {}) });

        if (resultChars >= maxResultChars) {
          console.log(`max resultChars : ${resultChars} of ${maxResultChars}, forcing submit turn`);
          messages.push({ role: 'user', content: budgetNote });
          forcedSubmitTurn = true;
          break;
        }
      }

      if (toolCalls.length > maxToolCalls) {
        messages.push({ role: 'user', content: budgetNote });
        forcedSubmitTurn = true;
      }
    }
  } catch (err) {
    return stopped([`ข้อผิดพลาดระหว่างวงจร: ${(err as Error).message}`], 'error');
  }

  function stopped(notes: string[], status: CriterionAgentStatus = 'stopped-limit'): CriterionAgentResult {
    return {
      criterion_id: config.criterionId,
      reason: 'ยังไม่สรุปผลได้ครบตามกำหนด',
      evidence: [],
      evidence_rejected: [],
      coverage: { frames_total: index.frames.length, frames_inspected: framesTouched.size },
      status,
      produced_by: llm.name,
      tool_calls: toolCalls,
      notes,
    };
  }

  function safeParse(s: string): Record<string, unknown> {
    try {
      return JSON.parse(s || '{}') as Record<string, unknown>;
    } catch {
      return { _raw: s.slice(0, 200) };
    }
  }
}

/** ดึง JSON object แรกออกจากข้อความ (ทน ```json fence และข้อความปนหน้า/หลัง) */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  const end = text.lastIndexOf('}');
  if (end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** แทรก node_ids จาก evidence ที่โมเดลส่งมา เพื่อนับ coverage */
function fieldValues(evidence: unknown): unknown[] {
  if (!Array.isArray(evidence)) return [];
  return evidence.flatMap((e: Record<string, unknown>) => e?.node_ids ?? []);
}

/**
 * บีบประวัติ tool messages ให้สั้นลงเมื่อรวมกันเกินขีด (เช่น ITPM ของ tier ฟรี)
 * เก็บผลล่าสุด 2 รอบแบบเต็ม — รอบเก่าตัดเหลือต้น ๆ พอให้โมเดลรู้ว่าเคยเจออะไร
 * ตัดแบบ deterministic (ตามลำดับข้อความ) — อินพุตเดิมได้ประวัติเดิมเสมอ
 */
export function compactHistory(messages: AgentChatMessage[], limitChars: number): void {
  let total = messages.reduce((sum, m) => sum + ('content' in m && m.content ? m.content.length : 0), 0);
  if (total <= limitChars) return;

  const toolIdx = messages.map((m, i) => (m.role === 'tool' ? i : -1)).filter((i) => i >= 0);
  const keepFull = new Set(toolIdx.slice(-2));

  for (const i of toolIdx) {
    if (keepFull.has(i)) continue;
    const m = messages[i];
    if (m.role !== 'tool' || m.content.length <= 220) continue;
    const before = m.content.length;
    m.content = `${m.content.slice(0, 180)} …(บีบจากประวัติ เดิม ${before} ตัวอักษร — ผลล่าสุดยังเต็มอยู่)`;
    total -= before - m.content.length;
    if (total <= limitChars) return;
  }

  // ยังเกิน → ตัด assistant content รอบเก่าด้วย
  for (const m of messages) {
    if (m.role === 'assistant' && m.content && m.content.length > 220) {
      const before = m.content.length;
      m.content = `${m.content.slice(0, 160)} …(บีบจากประวัติ)`;
      total -= before - m.content.length;
      if (total <= limitChars) return;
    }
  }
}


// ───────────────────── แปลงผลเข้าเรคคอร์ดคะแนนของระบบ ─────────────────────

/**
 * แปลง CriterionAgentResult (ของเกณฑ์ใดก็ได้) เป็น CriterionScore ที่ UI/evaluation ใช้
 * - frameId ของหลักฐาน = frame ของ node แรกที่ validate ผ่าน
 * - ไม่มี level (หมดงบ/error) → score = ระดับต่ำสุดของเกณฑ์ แต่ needsHuman = true เสมอ
 */
export function agentResultToCriterionScore(
  result: CriterionAgentResult,
  index: NodeIndex,
  criterion: Criterion,
): CriterionScore {
  const evidence: CriterionScore['evidence'] = [];
  for (const ev of result.evidence) {
    const first = ev.node_ids[0];
    const rec: NodeRecord | undefined = first ? index.nodes.get(first) : undefined;
    const values = ev.observed_values ? ` = ${ev.observed_values.join(', ')}${ev.unit ? ` ${ev.unit}` : ''}` : '';
    evidence.push({
      frameId: rec?.frameId ?? first ?? 'unknown',
      note: `${ev.property}${values} @ node ${ev.node_ids.map((id) => nodeDescriptor(index, id)).join(', ')}${ev.verified_by ? ` [ตรวจกับ: ${ev.verified_by}]` : ''}`,
    });
  }

  const needsHuman = result.status !== 'completed' || result.level === undefined;
  const lowest = criterion.levels.map((l) => l.score).sort((a, b) => a - b)[0] ?? 0;

  return {
    criterionId: result.criterion_id,
    score: result.level ?? lowest,
    reason: result.reason,
    evidence,
    source: 'agent',
    producedBy: `criterion-agent:${result.produced_by}`,
    needsHuman,
    agentStatus: result.status,
    evidenceRejected: result.evidence_rejected.map((r) => r.reason),
  };
}
