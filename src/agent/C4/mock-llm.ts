import type { AgentTool } from '../tools/index.ts';
import type { AgentChatMessage, AgentLLM, LlmTurn, ToolChoice } from './llm-client.ts';

/**
 * LLM ปลอมสำหรับปุ่ม "ใช้ Mock" ใน UI และเทสต์ — ไม่ต้องมี API key / อินเทอร์เน็ต
 * เรียก list_frames หนึ่งครั้งแล้วส่ง level 0 พร้อมเหตุผลที่บอกชัดว่าเป็น mock
 *
 * ห้ามนำคะแนนจากตัวนี้ไปรายงานเด็ดขาด — มันไม่ได้วิเคราะห์งานเลย
 */
export class MockAgentLLM implements AgentLLM {
  readonly name = 'mock-agent';

  async chat(messages: AgentChatMessage[], _tools: AgentTool[], _toolChoice?: ToolChoice): Promise<LlmTurn> {
    const hasToolResult = messages.some((m) => m.role === 'tool');
    if (!hasToolResult) {
      return { content: null, tool_calls: [{ id: 'mock-1', name: 'list_frames', arguments: '{}' }] };
    }
    return {
      content: null,
      tool_calls: [
        {
          id: 'mock-2',
          name: 'submit_result',
          arguments: JSON.stringify({
            level: 0,
            reason: '[MOCK] ผลจำลอง ไม่ได้วิเคราะห์ชิ้นงานจริง',
            evidence: [],
          }),
        },
      ],
    };
  }
}
