import { anonymizeSnapshot, type SubmissionIdentity } from './anonymize.ts';
import { GuardedAgentLLM } from '../agent/C4/guarded-llm.ts';
import { agentResultToCriterionScore, runCriterionAgent } from '../agent/C4/criterion-agent.ts';
import type { AgentLLM } from '../agent/C4/llm-client.ts';
import { getAgentFactory } from '../agent/C4/registry.ts';
import { buildNodeIndex, type FigmaSnapshot } from './adapter/node-index.ts';
import type { CriterionScore, GradingRecord, Rubric, TraceEntry } from '../types.ts';

/**
 * ตัวเดินท่อของระบบ agent — ฟังก์ชันเดียวที่ฝั่งเว็บเรียก (แทน grade() เดิม)
 *
 *   policy → ถอดตัวตน snapshot → สร้าง NodeIndex ครั้งเดียว
 *     → รัน criterion agent ทีละเกณฑ์ → รวมคะแนน → บันทึกสืบย้อน
 *
 * ที่ไม่ทำโดยตั้งใจ:
 *   - ไม่ประกาศคะแนนให้นักศึกษา (status = awaiting-instructor เสมอ)
 *   - ไม่เดาคะแนนของเกณฑ์ที่ยังไม่มี agent → needsHuman ให้อาจารย์ตรวจ
 *   - เกณฑ์ที่ needsHuman ไม่นับในคะแนนรวม (ดู gradedCriteria)
 */
/**
 * นโยบาย "ไม่ออกนอกคณะ" ระดับโค้ด — LLM ที่รันในคณะ (vllm) และ mock ผ่านได้เสมอ
 * ตัวอื่นต้องมีความยินยอมรายชิ้น
 */
export function assertMayLeaveFaculty(externalUseConsent: boolean | undefined, llmName: string): void {
  const stays = llmName.startsWith('vllm') || llmName.startsWith('mock');
  if (!stays && externalUseConsent !== true) {
    throw new Error(
      `ปฏิเสธการส่งออก: ${llmName} ออกนอกคณะ แต่ชิ้นงานนี้ไม่มีความยินยอมรายชิ้น (ดูเอกสาร 01 §4.4.6)`,
    );
  }
}

export type AgentGradeInput = {
  snapshot: FigmaSnapshot;
  rubric: Rubric;
  llm: AgentLLM;
  identity: SubmissionIdentity;
  /** ความยินยอมรายชิ้นให้ส่งข้อมูลออกนอกคณะ — จำเป็นเมื่อใช้ LLM ภายนอก */
  externalUseConsent?: boolean;
  /** บันทึกจาก snapshot-loader เช่น ใช้ fallback จากไฟล์ local */
  loadNotes?: string[];
  maxToolCalls?: number;
};

export type AgentGradeOutput = {
  record: GradingRecord;
  frames: { id: string; name: string; size?: string }[];
};

export async function agentGrade(input: AgentGradeInput): Promise<AgentGradeOutput> {
  const { snapshot, rubric, identity } = input;
  const trace: TraceEntry[] = [];
  const log = (step: string, detail: string) => trace.push({ at: new Date().toISOString(), step, detail });

  // ── Policy Guard ──
  assertMayLeaveFaculty(input.externalUseConsent, input.llm.name);
  log('policy', `อนุญาตให้ใช้ ${input.llm.name} กับชิ้นงานนี้`);
  for (const note of input.loadNotes ?? []) log('snapshot', note);

  // ── ถอดตัวตน แล้วสร้าง index จากฉบับที่ถอดแล้วเท่านั้น ──
  const { snapshot: safe, alias, forbidden } = anonymizeSnapshot(snapshot, identity);
  log('anonymize', `แทนด้วยรหัส ${alias} · กันสตริงต้องห้าม ${forbidden.length} รายการ`);

  const index = buildNodeIndex(safe);
  log('index', `${index.nodes.size} nodes · ${index.frames.length} หน้าจอ (snapshot origin: ${snapshot.origin})`);

  // ทุก request ที่ออกไปผ่าน assertClean
  const llm = new GuardedAgentLLM(input.llm, forbidden);

  // ── รัน agent ทีละเกณฑ์ (ทีละตัวเพื่อไม่ชน rate limit) ──
  const scores: CriterionScore[] = [];
  const toolCalls: NonNullable<GradingRecord['toolCalls']> = [];

  for (const criterion of rubric.criteria) {
    if (criterion.layer === 'human') {
      log('agent', `${criterion.id}: layer = human → ให้อาจารย์ตรวจเอง (ไม่เรียก agent)`);
      scores.push({
        criterionId: criterion.id,
        score: 0,
        reason: 'เกณฑ์นี้ rubric กำหนดให้อาจารย์ตรวจเท่านั้น',
        evidence: [],
        source: 'instructor',
        producedBy: 'none',
        needsHuman: true,
        agentStatus: 'human-only',
      });
      continue;
    }

    const factory = getAgentFactory(criterion.id);
    if (!factory) {
      log('agent', `${criterion.id}: ยังไม่มี agent ของเกณฑ์นี้ → ให้อาจารย์ตรวจเอง`);
      scores.push({
        criterionId: criterion.id,
        score: 0,
        reason: 'ยังไม่มี agent สำหรับเกณฑ์นี้ — ต้องให้อาจารย์ตรวจ',
        evidence: [],
        source: 'agent',
        producedBy: 'none',
        needsHuman: true,
        agentStatus: 'no-agent',
      });
      continue;
    }

    try {
      const config = factory(criterion, index);
      if (input.maxToolCalls) config.maxToolCalls = input.maxToolCalls;
      const result = await runCriterionAgent(config, index, llm);
      const score = agentResultToCriterionScore(result, index, criterion);
      scores.push(score);
      for (const t of result.tool_calls) {
        toolCalls.push({ criterionId: criterion.id, tool: t.tool, args: t.args, resultChars: t.result_chars, at: t.at });
      }
      log(
        'agent',
        `${criterion.id}: ${result.status} · level ${result.level ?? '-'} · ${result.tool_calls.length} tool calls · ` +
          `ครอบคลุม ${result.coverage.frames_inspected}/${result.coverage.frames_total} หน้าจอ`,
      );
    } catch (err) {
      // agent พังหนึ่งเกณฑ์ ไม่ควรทำให้ทั้งชิ้นงานล้ม
      log('agent', `${criterion.id}: error — ${(err as Error).message}`);
      scores.push({
        criterionId: criterion.id,
        score: 0,
        reason: `agent ทำงานผิดพลาด: ${(err as Error).message}`,
        evidence: [],
        source: 'agent',
        producedBy: input.llm.name,
        needsHuman: true,
        agentStatus: 'error',
      });
    }
  }

  // ── รวมคะแนน: เฉพาะเกณฑ์ที่ agent ให้คะแนนได้ ──
  const graded = scores.filter((s) => !s.needsHuman);
  const weightedTotal = rubric.criteria.reduce((sum, c) => {
    const s = graded.find((x) => x.criterionId === c.id);
    return s ? sum + (s.score / c.max) * c.weight : sum;
  }, 0);
  log('merge', `คะแนนถ่วงน้ำหนัก ${(weightedTotal * 100).toFixed(1)} จาก 100 (นับ ${graded.length}/${scores.length} เกณฑ์ที่ agent ให้คะแนนได้)`);
  log('status', 'รอการยืนยันของอาจารย์ — นักศึกษายังไม่เห็นคะแนนนี้');

  const record: GradingRecord = {
    submissionId: `figma-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    rubricId: rubric.id,
    rubricVersion: rubric.version,
    alias,
    fileName: snapshot.fileName,
    studentId: identity.students[0]?.id,
    studentName: identity.students[0]?.name,
    scores,
    weightedTotal,
    status: 'awaiting-instructor',
    trace,
    toolCalls,
    gradedCriteria: { graded: graded.length, total: scores.length },
  };

  const frames = index.frames
    .map((id) => index.nodes.get(id))
    .filter((f): f is NonNullable<typeof f> => !!f)
    .map((f) => ({ id: f.id, name: f.name, size: f.bbox ? `${f.bbox.w}×${f.bbox.h}` : undefined }));

  return { record, frames };
}
