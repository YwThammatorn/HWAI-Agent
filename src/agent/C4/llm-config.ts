import { GroqAgentLLM, VllmAgentLLM, type AgentLLM, type OpenAICompatOptions } from './llm-client.ts';

/**
 * ตั้งค่า LLM จาก env (ไม่ hardcode URL/คีย์/ชื่อโมเดล) — ใช้กับ vLLM (OpenAI-compatible) บนเครื่อง GPU ของภาควิชา
 *   LLM_BASE_URL     เช่น http://localhost:8000/v1 (ผ่าน SSH tunnel)   ← ตั้งตัวนี้ = ใช้ vLLM
 *   LLM_API_KEY      คีย์ (ยังไม่เปิด --api-key ใส่อะไรก็ได้ เช่น not-needed)
 *   LLM_MODEL        เช่น Qwen/Qwen3-4B-Instruct-2507
 *   LLM_TEMPERATURE  (0.2)   LLM_TOP_P (0.8)   LLM_TOP_K (20)
 *   LLM_MAX_TOKENS   (1024, เพดาน 16384)
 *   LLM_CONCURRENCY  (4)     LLM_TIMEOUT_MS (120000)   LLM_RETRIES (3)
 *   LLM_CONTEXT_TOKENS (32768 = vLLM --max-model-len)
 * ไม่ตั้ง LLM_BASE_URL = ใช้ Groq เหมือนเดิม (GROQ_API_KEY)
 */
export type LlmConfig = {
  baseUrl: string;
  apiKey?: string;
  model: string;
  temperature: number;
  topP: number;
  topK: number;
  maxTokens: number;
  concurrency: number;
  timeoutMs: number;
  retries: number;
  contextTokens: number;
};

export const MAX_TOKENS_CEILING = 16_384;

function num(v: string | undefined, def: number, min = -Infinity): number {
  if (v === undefined || v.trim() === '') return def;
  const n = Number(v);
  return Number.isFinite(n) && n >= min ? n : def;
}

/** คืน null ถ้าไม่ได้ตั้ง LLM_BASE_URL; throw ถ้าตั้ง URL แต่ขาด LLM_MODEL */
export function loadLlmConfig(env: Record<string, string | undefined> = process.env): LlmConfig | null {
  const raw = env.LLM_BASE_URL?.trim();
  if (!raw) return null;
  const model = env.LLM_MODEL?.trim();
  if (!model) throw new Error('ตั้ง LLM_BASE_URL แล้วแต่ยังไม่ได้ตั้ง LLM_MODEL (เช่น Qwen/Qwen3-4B-Instruct-2507)');
  return {
    // class ต่อ /v1 ให้เอง — ตัด /v1 ท้าย URL ออกเพื่อให้ใส่แบบ OpenAI SDK (…/v1) ได้
    baseUrl: raw.replace(/\/+$/, '').replace(/\/v1$/, ''),
    apiKey: env.LLM_API_KEY?.trim() || undefined,
    model,
    temperature: num(env.LLM_TEMPERATURE, 0.2, 0),
    topP: num(env.LLM_TOP_P, 0.8, 0),
    topK: Math.floor(num(env.LLM_TOP_K, 20, 0)),
    maxTokens: Math.min(Math.max(1, Math.floor(num(env.LLM_MAX_TOKENS ?? env.AGENT_MAX_TOKENS, 1024, 1))), MAX_TOKENS_CEILING),
    concurrency: Math.max(1, Math.floor(num(env.LLM_CONCURRENCY, 4, 1))),
    timeoutMs: Math.max(1000, num(env.LLM_TIMEOUT_MS, 120_000, 1000)),
    retries: Math.max(0, Math.floor(num(env.LLM_RETRIES, 3, 0))),
    contextTokens: Math.max(2048, Math.floor(num(env.LLM_CONTEXT_TOKENS, 32_768, 2048))),
  };
}

export function createVllmLlm(cfg: LlmConfig, extra: Partial<OpenAICompatOptions> = {}): VllmAgentLLM {
  return new VllmAgentLLM(cfg.baseUrl, cfg.model, cfg.timeoutMs, {
    apiKey: cfg.apiKey,
    temperature: cfg.temperature,
    topP: cfg.topP,
    topK: cfg.topK,
    maxTokens: cfg.maxTokens,
    concurrency: cfg.concurrency,
    transientRetries: cfg.retries,
    healthCheck: true,
    contextTokens: cfg.contextTokens,
    ...extra,
  });
}

/** เลือก LLM จาก env: LLM_BASE_URL → vLLM, ไม่งั้น Groq (ต้องมี GROQ_API_KEY) — โยน error ข้อความไทยถ้าตั้งไม่ครบ */
export function createAgentLlmFromEnv(
  env: Record<string, string | undefined> = process.env,
  modelOverride?: string,
  extra: Partial<OpenAICompatOptions> = {},
): AgentLLM {
  const cfg = loadLlmConfig(env);
  if (cfg) return createVllmLlm(modelOverride ? { ...cfg, model: modelOverride } : cfg, extra);
  const key = env.GROQ_API_KEY;
  if (!key) throw new Error('ยังไม่ได้ตั้ง LLM_BASE_URL (vLLM) หรือ GROQ_API_KEY — กรุณาตั้งค่าอย่างใดอย่างหนึ่ง (ดู .env.example)');
  return new GroqAgentLLM(key, modelOverride || env.AGENT_MODEL || undefined, undefined, extra);
}
