import type { NodeIndex } from '../../main/adapter/node-index.ts';
import type { Criterion } from '../../types.ts';
import type { CriterionAgentConfig } from './criterion-agent.ts';
import { buildC4SystemPrompt, c4CoverageTargets, validateC4Submit } from './c4-layout-agent.ts';

/**
 * Registry — จับคู่ "เกณฑ์ใน rubric" กับ "config ของ criterion agent ที่ตรวจเกณฑ์นั้น"
 *
 * - รับ Criterion จาก rubric CSV (anchor/levels มาจาก CSV ไม่ฝังในโค้ด) แล้วคืน config
 *   ให้ runCriterionAgent เรียกต่อ
 * - เกณฑ์ที่ยังไม่มีในตาราง agent-grade จะไม่เดาคะแนน แต่ส่งให้อาจารย์ตรวจ (needs-human)
 * - เพิ่ม agent ใหม่ = เพิ่มหนึ่งบรรทัดที่นี่ ไม่ต้องแตะ server หรือ agent-grade
 *
 * ตั้งใจให้บางที่สุด เพื่อให้ Generic Criterion Runtime ในอนาคตมาแทนหรือต่อยอดได้
 */
export type AgentFactory = (criterion: Criterion, index: NodeIndex) => CriterionAgentConfig;

export const CRITERION_AGENTS: Record<string, AgentFactory> = {
  C4: (criterion, index) => ({
    criterionId: criterion.id,
    systemPrompt: buildC4SystemPrompt(index, criterion),
    validateSubmit: validateC4Submit,
    coverage: c4CoverageTargets,
  }),
};

export function getAgentFactory(criterionId: string): AgentFactory | undefined {
  return Object.hasOwn(CRITERION_AGENTS, criterionId) ? CRITERION_AGENTS[criterionId] : undefined;
}
