import { assertClean } from '../../main/anonymize.ts';
import type { AgentTool } from '../tools/index.ts';
import type { AgentChatMessage, AgentLLM, LlmTurn, ToolChoice } from './llm-client.ts';

/**
 * ห่อ AgentLLM ใด ๆ ให้ตรวจ "ทุก request" ด้วย assertClean ก่อนออกจากเครื่อง
 * ครอบทั้งข้อความระบบ, ผล tool ที่ย้อนกลับเข้าไป และประวัติการสนทนา
 */
export class GuardedAgentLLM implements AgentLLM {
  readonly name: string;
  readonly #inner: AgentLLM;
  readonly #forbidden: string[];

  constructor(inner: AgentLLM, forbidden: string[]) {
    this.#inner = inner;
    this.#forbidden = forbidden;
    this.name = inner.name;
  }

  usageSummary() {
    return this.#inner.usageSummary?.();
  }

  async chat(messages: AgentChatMessage[], tools: AgentTool[], toolChoice?: ToolChoice): Promise<LlmTurn> {
    assertClean(JSON.stringify(messages), this.#forbidden);
    return this.#inner.chat(messages, tools, toolChoice);
  }
}
