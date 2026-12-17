import type { AgentTool } from '../tools/index.ts';

/**
 * ════════════════════════════════════════════════════════════════════
 *  Phase 3 — ตัวต่อ LLM สำหรับ Agent Loop
 *  (คุยแบบหลายรอบเพื่อให้โมเดลเรียก tools ได้ ตามแนวทาง Agent_Criterion_Guide)
 * ════════════════════════════════════════════════════════════════════
 *
 * ใช้ OpenAI-style chat completions (Groq เข้ากันได้):
 *   POST /v1/chat/completions พร้อม tools[] และ tool_choice
 *
 * GroqAgentLLM = API ภายนอก (ต้องผ่านชั้นถอดตัวตน) · VllmAgentLLM = vLLM บน GPU ของภาควิชา
 * (ข้อมูลไม่ออกนอกคณะ) — ทั้งสองใช้ OpenAI-compatible endpoint เดียวกัน
 */

export type AgentChatMessage =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: { type: 'function'; id: string; function: { name: string; arguments: string } }[];
    }
  | { role: 'tool'; tool_call_id: string; content: string };

export type ToolChoice = 'auto' | { type: 'function'; function: { name: string } };

export type LlmTurn = {
  content: string | null;
  tool_calls: { id: string; name: string; arguments: string }[];
};

export interface AgentLLM {
  readonly name: string;
  chat(
    messages: AgentChatMessage[],
    tools: AgentTool[],
    toolChoice?: ToolChoice,
  ): Promise<LlmTurn>;
}

/** แปลง AgentTool → payload รูป OpenAI function-calling */
export function toolsToApiPayload(tools: AgentTool[]): object[] {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

/** อ่านเวลารอจากข้อความ 429 ของ Groq เช่น "Please try again in 37.79s" — ไม่ใช่ 429 คืน null */
function parseRateLimitWait(message: string): number | null {
  if (!message.includes('429')) return null;
  const m = message.match(/try again in ([0-9.]+)s/i);
  return m ? Math.min(Number(m[1]) + 1, 90) : 60;
}

export type OpenAICompatOptions = {
  name: string;
  /** เช่น https://api.groq.com/openai หรือ http://<gpu-host>:8000 (ไม่ต้องมี /v1 ต่อท้าย) */
  baseUrl: string;
  model: string;
  /** vLLM ภายในคณะไม่ต้องใช้คีย์ */
  apiKey?: string;
  timeoutMs?: number;
};

/** ตัวต่อ chat completions แบบ OpenAI-compatible ที่รองรับ tool calling */
export class OpenAICompatAgentLLM implements AgentLLM {
  readonly name: string;
  readonly #baseUrl: string;
  readonly #apiKey?: string;
  readonly #model: string;
  readonly #timeoutMs: number;

  constructor(opts: OpenAICompatOptions) {
    this.name = opts.name;
    this.#baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.#apiKey = opts.apiKey;
    this.#model = opts.model;
    this.#timeoutMs = opts.timeoutMs ?? 120_000;
  }

  async chat(
    messages: AgentChatMessage[],
    tools: AgentTool[],
    toolChoice: ToolChoice = 'auto',
  ): Promise<LlmTurn> {
    // tool_use_failed = โมเดลสร้าง tool call ผิดรูป (เช่น ชื่อ tool เพี้ยน "list prostituer_frames")
    // ลองใหม่ได้ โดยเติมคำเตือนพร้อมรายชื่อ tool ที่ถูกต้องเพื่อเปลี่ยนบริบทที่ทำให้ตอบเพี้ยน
    let msgs = messages;
    for (let malformed = 0; ; malformed++) {
      try {
        return await this.#chatWithRateLimitRetry(msgs, tools, toolChoice);
      } catch (err) {
        if (malformed >= 2 || !(err as Error).message.includes('tool_use_failed')) throw err;
        console.warn(`  ⚠️ โมเดลเรียก tool ผิดรูป — ลองใหม่ (${malformed + 1}/2)`);
        msgs = [
          ...messages,
          {
            role: 'user',
            content:
              'การเรียก tool ครั้งก่อนผิดรูปแบบ กรุณาเรียกใหม่โดยใช้ชื่อ tool ตรงตัวอักษรจากรายการนี้เท่านั้น: ' +
              tools.map((t) => t.name).join(', '),
          },
        ];
      }
    }
  }

  async #chatWithRateLimitRetry(
    messages: AgentChatMessage[],
    tools: AgentTool[],
    toolChoice: ToolChoice,
  ): Promise<LlmTurn> {
    // 429 = rate limit ของ tier ฟรี — รอตามเวลาที่ API แจ้งแล้วลองใหม่ได้รอบครั้งคู่
    for (let attempt = 3; ; attempt--) {
      try {
        return await this.#chatOnce(messages, tools, toolChoice);
      } catch (err) {
        const waitSec = parseRateLimitWait((err as Error).message);
        if (attempt <= 1 || waitSec === null) throw err;
        console.warn(
          `  ⏳ 429 rate limit (token/min เต็ม) — รอ ${Math.ceil(waitSec)} วินาที แล้วลองใหม่ (เหลือ ${attempt - 1} ครั้ง)`,
        );
        await new Promise((r) => setTimeout(r, (waitSec + 1) * 1000));
      }
    }
  }

  async #chatOnce(
    messages: AgentChatMessage[],
    tools: AgentTool[],
    toolChoice: ToolChoice,
  ): Promise<LlmTurn> {
    const body: Record<string, unknown> = {
      model: this.#model,
      messages,
      temperature: 0, // การตรวจงานต้องการผลซ้ำได้
      max_tokens: 4096,
      tools: toolsToApiPayload(tools),
    };
    // บังคับเรียก tool เมื่อใช้ (toolChoice: 'auto' ไม่ต้องใส่ — เหมือน OpenAI)
    if (toolChoice !== 'auto') body.tool_choice = toolChoice;

    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.#apiKey) headers.authorization = `Bearer ${this.#apiKey}`;
    const res = await fetch(`${this.#baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.#timeoutMs),
    });

    if (!res.ok) throw new Error(`${this.name} ตอบ ${res.status}: ${await res.text()}`);

    const json = (await res.json()) as {
      choices: { message: { content: string | null; tool_calls?: {
        id: string;
        function: { name: string; arguments: string };
      }[] } }[];
    };
    const msg = json.choices[0]?.message;
    return {
      content: msg?.content ?? null,
      tool_calls: (msg?.tool_calls ?? []).map((tc) => ({
        id: tc.id,
        name: tc.function.name,
        arguments: tc.function.arguments,
      })),
    };
  }
}

export class GroqAgentLLM extends OpenAICompatAgentLLM {
  constructor(apiKey: string, model = 'qwen/qwen3.8-27b', timeoutMs = 120_000) {
    super({ name: `groq-agent:${model}`, baseUrl: 'https://api.groq.com/openai', model, apiKey, timeoutMs });
  }
}

/** vLLM บนเครื่อง GPU ของภาควิชา — เครือข่ายภายใน ไม่ต้องมีคีย์ ชื่อขึ้นต้นด้วย vllm เพื่อผ่าน policy */
export class VllmAgentLLM extends OpenAICompatAgentLLM {
  constructor(baseUrl: string, model: string, timeoutMs = 120_000) {
    super({ name: `vllm:${model}`, baseUrl, model, timeoutMs });
  }
}
