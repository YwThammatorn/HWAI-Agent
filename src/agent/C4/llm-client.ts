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

/** สถิติการเรียก LLM ตลอดอายุ instance — ไว้ log ตอนจบ CLI (ไม่เข้ารายงาน) */
export type LlmUsageSummary = {
  /** request ที่ส่งจริงทั้งหมด รวมที่โดน 429/400 */
  requests: number;
  succeeded: number;
  rateLimited: number;
  otherErrors: number;
  /** นับเฉพาะ request ที่สำเร็จ (error ไม่มี usage) */
  inputTokens: number;
  outputTokens: number;
};

export interface AgentLLM {
  readonly name: string;
  /** (ถ้ามี) สถิติ request/token สะสม */
  usageSummary?(): LlmUsageSummary;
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

/** error ของ HTTP ที่ไม่ OK — เก็บ status กับเวลารอที่ server แจ้ง (ถ้ามี) ไว้ให้ชั้น retry ใช้ */
class LlmHttpError extends Error {
  readonly status: number;
  readonly retryAfterSec: number | null;
  constructor(message: string, status: number, retryAfterSec: number | null) {
    super(message);
    this.status = status;
    this.retryAfterSec = retryAfterSec;
  }
}

/** แปลงค่าเวลาแบบ Groq เช่น "7.66s", "2m59.56s", "250ms" หรือเลขวินาทีล้วน → วินาที (อ่านไม่ได้ = null) */
export function parseDurationSec(v: string | null | undefined): number | null {
  if (!v) return null;
  const t = v.trim();
  if (/^[0-9.]+$/.test(t)) return Number(t);
  const m = t.match(/^(?:(\d+)h)?(?:(\d+)m(?!s))?(?:([0-9.]+)s)?(?:([0-9.]+)ms)?$/);
  if (!m || !m[0]) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) + Number(m[4] ?? 0) / 1000;
}

/**
 * เวลารอก่อนลองใหม่หลังโดน 429: header retry-after → x-ratelimit-reset-tokens →
 * ข้อความ "try again in Xs" → backoff แบบทวีคูณ (ลำดับความน่าเชื่อถือ) บวกเผื่อ 1 วินาที เพดาน 90 วินาที
 */
export function rateLimitWaitSec(err: LlmHttpError, attemptIndex: number): number {
  const fromText = err.message.match(/try again in ([0-9.]+(?:ms|s|m)?[0-9.]*s?)/i);
  const sec =
    err.retryAfterSec ??
    parseDurationSec(fromText?.[1]) ??
    Math.min(5 * 2 ** attemptIndex, 60);
  return Math.min(sec + 1, 90);
}

/**
 * ตัวคุมโควตา token ต่อนาที (TPM) ฝั่งเรา — จำ token ที่ใช้ใน 60 วินาทีล่าสุด
 * แล้วรอ "ก่อนส่ง" ถ้าส่งแล้วจะเกินเพดาน แทนที่จะชน 429 แล้วค่อยรอ
 * ใช้ร่วมกันทั้งโปรเซสต่อ (โฮสต์+โมเดล) เพราะโควตาของ Groq เป็นระดับ org
 */
export class TokenPacer {
  readonly #limit: number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #now: () => number;
  #events: { at: number; tokens: number }[] = [];

  /** limit <= 0 = ปิดการคุม */
  constructor(limit: number, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), now = () => Date.now()) {
    this.#limit = limit;
    this.#sleep = sleep;
    this.#now = now;
  }

  #prune(): number {
    const cutoff = this.#now() - 60_000;
    this.#events = this.#events.filter((e) => e.at > cutoff);
    return this.#events.reduce((s, e) => s + e.tokens, 0);
  }

  /** รอจนส่ง estimate token ได้โดยไม่เกินเพดาน แล้วจองโควตาไว้ คืนตัวปรับค่าจริงหลังได้ usage */
  async reserve(estimate: number): Promise<(actual: number) => void> {
    if (this.#limit > 0) {
      const need = Math.min(estimate, this.#limit);
      for (;;) {
        const used = this.#prune();
        if (used + need <= this.#limit || this.#events.length === 0) break;
        // รอจนรายการเก่าสุดหลุดหน้าต่าง 60 วินาที แล้วคำนวณใหม่
        const waitMs = Math.max(this.#events[0].at + 60_000 - this.#now(), 0) + 50;
        console.warn(`  ⏳ ชะลอส่ง ~${Math.ceil(waitMs / 1000)} วินาที ให้ token ต่อนาทีไม่เกินโควตา`);
        await this.#sleep(waitMs);
      }
    }
    const ev = { at: this.#now(), tokens: estimate };
    this.#events.push(ev);
    return (actual) => {
      if (actual > 0) ev.tokens = actual;
    };
  }
}

const sharedPacers = new Map<string, TokenPacer>();
function sharedPacer(key: string, limit: number): TokenPacer {
  const k = `${key}|${limit}`;
  let p = sharedPacers.get(k);
  if (!p) sharedPacers.set(k, (p = new TokenPacer(limit)));
  return p;
}

/** ประมาณ token ของ request: ผสมไทย/JSON ราว 1 token ต่อ ~3 ตัวอักษร (ปรับจริงด้วย usage หลังตอบ) + max_tokens ที่ Groq อาจจองไว้ */
export function estimateRequestTokens(bodyChars: number, _maxTokens = 0): number {
  // Groq จำกัดที่ ITPM (input tokens ต่อนาที) — max_tokens ไม่ถูกนับ จึงประมาณจากขนาด request อย่างเดียว
  return Math.ceil(bodyChars / 3);
}

export type OpenAICompatOptions = {
  name: string;
  /** เช่น https://api.groq.com/openai หรือ http://<gpu-host>:8000 (ไม่ต้องมี /v1 ต่อท้าย) */
  baseUrl: string;
  model: string;
  /** vLLM ภายในคณะไม่ต้องใช้คีย์ */
  apiKey?: string;
  timeoutMs?: number;
  /** เพดาน token ของคำตอบ (ค่าเริ่มต้น 1024 — คำตอบเราเป็น JSON สั้น ๆ; ยิ่งน้อยยิ่งจองโควตา TPM น้อย) */
  maxTokens?: number;
  /** โควตา TPM ของโฮสต์ที่ตั้งไว้ให้ pacing (0/ไม่ใส่ = ไม่คุมล่วงหน้า) — ใช้ 90% ของค่านี้จริง */
  tpmLimit?: number;
  /** ลองใหม่เมื่อโดน 429 สูงสุดกี่ครั้งรวมครั้งแรก (ค่าเริ่มต้น 5) */
  maxAttempts?: number;
  /** ฉีดฟังก์ชันรอเพื่อทดสอบ */
  sleep?: (ms: number) => Promise<void>;
};

/** ตัวต่อ chat completions แบบ OpenAI-compatible ที่รองรับ tool calling */
export class OpenAICompatAgentLLM implements AgentLLM {
  readonly name: string;
  readonly #baseUrl: string;
  readonly #apiKey?: string;
  readonly #model: string;
  readonly #timeoutMs: number;
  readonly #maxTokens: number;
  readonly #maxAttempts: number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #pacer: TokenPacer;

  constructor(opts: OpenAICompatOptions) {
    this.name = opts.name;
    this.#baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.#apiKey = opts.apiKey;
    this.#model = opts.model;
    this.#timeoutMs = opts.timeoutMs ?? 120_000;
    this.#maxTokens = opts.maxTokens ?? 1024;
    this.#maxAttempts = opts.maxAttempts ?? 5;
    this.#sleep = opts.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
    const budget = Math.floor((opts.tpmLimit ?? 0) * 0.9);
    this.#pacer = opts.sleep
      ? new TokenPacer(budget, opts.sleep)
      : sharedPacer(`${this.#baseUrl}|${this.#model}|${this.#apiKey ?? ''}`, budget);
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
    // 429 = เกินโควตา — รอตามที่ server แจ้ง (retry-after) แล้วลองใหม่ ไม่เจอเวลาแจ้งใช้ backoff ทวีคูณ
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.#chatOnce(messages, tools, toolChoice);
      } catch (err) {
        if (!(err instanceof LlmHttpError) || err.status !== 429 || attempt >= this.#maxAttempts) throw err;
        const waitSec = rateLimitWaitSec(err, attempt - 1);
        console.warn(
          `  ⏳ 429 rate limit (TPM เต็ม) — รอ ${Math.ceil(waitSec)} วินาที แล้วลองใหม่ (ครั้งที่ ${attempt + 1}/${this.#maxAttempts})`,
        );
        await this.#sleep(waitSec * 1000);
      }
    }
  }

  /** สถิติสะสม + log ต่อ request (console เท่านั้น — ไม่เข้ารายงาน) */
  #stats: LlmUsageSummary = { requests: 0, succeeded: 0, rateLimited: 0, otherErrors: 0, inputTokens: 0, outputTokens: 0 };

  usageSummary(): LlmUsageSummary {
    return { ...this.#stats };
  }

  #logUsage(input?: number, output?: number): void {
    this.#stats.succeeded++;
    this.#stats.inputTokens += input ?? 0;
    this.#stats.outputTokens += output ?? 0;
    console.log(
      `  📊 request #${this.#stats.requests}: input ${input ?? '?'} · output ${output ?? '?'} token` +
        ` | สะสม input ${this.#stats.inputTokens} · output ${this.#stats.outputTokens}`,
    );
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
      max_tokens: this.#maxTokens,
      tools: toolsToApiPayload(tools),
    };
    // บังคับเรียก tool เมื่อใช้ (toolChoice: 'auto' ไม่ต้องใส่ — เหมือน OpenAI)
    if (toolChoice !== 'auto') body.tool_choice = toolChoice;

    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.#apiKey) headers.authorization = `Bearer ${this.#apiKey}`;
    const payload = JSON.stringify(body);
    // รอก่อนส่งถ้าจะเกินโควตา token ต่อนาที (ถ้าตั้ง tpmLimit)
    const settle = await this.#pacer.reserve(estimateRequestTokens(payload.length, this.#maxTokens));
    this.#stats.requests++;
    const res = await fetch(`${this.#baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers,
      body: payload,
      signal: AbortSignal.timeout(this.#timeoutMs),
    });

    if (!res.ok) {
      if (res.status === 429) this.#stats.rateLimited++;
      else this.#stats.otherErrors++;
      const retryAfter =
        parseDurationSec(res.headers.get('retry-after')) ??
        parseDurationSec(res.headers.get('x-ratelimit-reset-tokens'));
      throw new LlmHttpError(`${this.name} ตอบ ${res.status}: ${await res.text()}`, res.status, retryAfter);
    }

    const json = (await res.json()) as {
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      choices: { message: { content: string | null; tool_calls?: {
        id: string;
        function: { name: string; arguments: string };
      }[] } }[];
    };
    this.#logUsage(json.usage?.prompt_tokens, json.usage?.completion_tokens);
    settle(json.usage?.prompt_tokens ?? 0); // แทนค่าประมาณด้วย input token จริงที่ API รายงาน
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
    // AGENT_TPM_LIMIT: โควตา TPM ของ org (ที่เห็นจริง: ITPM 7000 ของ qwen3.8-27b ในแผน on_demand) — ค่าเริ่มต้น 0 = ปิด pacing (ใช้ retry-after แทน)
    const tpm = Number(process.env.AGENT_TPM_LIMIT ?? 0);
    super({
      name: `groq-agent:${model}`,
      baseUrl: 'https://api.groq.com/openai',
      model,
      apiKey,
      timeoutMs,
      tpmLimit: Number.isFinite(tpm) ? tpm : 0,
      maxTokens: Number(process.env.AGENT_MAX_TOKENS) > 0 ? Number(process.env.AGENT_MAX_TOKENS) : undefined,
    });
  }
}

/** vLLM บนเครื่อง GPU ของภาควิชา — เครือข่ายภายใน ไม่ต้องมีคีย์ ชื่อขึ้นต้นด้วย vllm เพื่อผ่าน policy */
export class VllmAgentLLM extends OpenAICompatAgentLLM {
  constructor(baseUrl: string, model: string, timeoutMs = 120_000) {
    super({ name: `vllm:${model}`, baseUrl, model, timeoutMs });
  }
}
