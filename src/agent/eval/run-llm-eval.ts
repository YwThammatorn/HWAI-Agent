import { writeFileSync, mkdirSync } from 'node:fs';
import { createAgentLlmFromEnv } from '../C4/llm-config.ts';
import { extractJsonObject, SUBMIT_RESULT_TOOL } from '../C4/criterion-agent.ts';
import { CRITERION_AGENT_TOOLS } from '../tools/index.ts';
import { EVAL_CASES, EVAL_SYSTEM_PROMPT, type EvalCase } from './llm-cases.ts';

/**
 * เทียบโมเดลด้วยชุดเคส HWAI: node --experimental-strip-types --env-file=.env src/agent/eval/run-llm-eval.ts [--out file.json] [--only T,J,H]
 * เปลี่ยนโมเดลด้วย LLM_MODEL / LLM_BASE_URL เท่านั้น (ไม่ต้องแก้โค้ด)
 */
function thaiOk(text: string): { ok: boolean; ratio: number; sentences: number } {
  const letters = text.replace(/[^\p{L}]/gu, '');
  const thai = (letters.match(/[\u0E00-\u0E7F]/g) ?? []).length;
  const ratio = letters.length ? thai / letters.length : 0;
  const sentences = text.split(/[.!?။]\s|\n+|(?<=[ก-๙])\s{1,}(?=[ก-๙])/u).filter((x) => x.trim().length > 8).length;
  return { ok: ratio >= 0.6 && sentences >= 3 && sentences <= 8, ratio, sentences };
}

async function main() {
  const argv = process.argv.slice(2);
  const out = argv[argv.indexOf('--out') + 1];
  const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1].split(',') : null;
  const llm = createAgentLlmFromEnv(process.env);
  const cases = EVAL_CASES.filter((c) => !only || only.some((p) => c.id.startsWith(p)));
  const tools = [...CRITERION_AGENT_TOOLS, SUBMIT_RESULT_TOOL];
  const rows: { id: string; kind: string; pass: boolean; detail: string; ms: number }[] = [];

  for (const c of cases) {
    const t0 = Date.now();
    let pass = false;
    let detail = '';
    try {
      const sys = { role: 'system' as const, content: EVAL_SYSTEM_PROMPT };
      const turn = await llm.chat([sys, { role: 'user', content: c.prompt }], c.kind === 'tool' ? tools : []);
      ({ pass, detail } = judge(c, turn));
    } catch (e) {
      detail = `error: ${(e as Error).message.slice(0, 120)}`;
    }
    rows.push({ id: c.id, kind: c.kind, pass, detail, ms: Date.now() - t0 });
    console.log(`${pass ? '✅' : '❌'} ${c.id} ${detail}`);
  }
  console.log(`\nโมเดล ${llm.name}`);
  for (const k of ['tool', 'json', 'thai']) {
    const r = rows.filter((x) => x.kind === k);
    if (r.length) console.log(`  ${k}: ${r.filter((x) => x.pass).length}/${r.length}`);
  }
  if (out) {
    mkdirSync(out.includes('/') ? out.slice(0, out.lastIndexOf('/')) : '.', { recursive: true });
    writeFileSync(out, JSON.stringify({ model: llm.name, at: new Date().toISOString(), rows }, null, 2));
  }
}

function judge(c: EvalCase, turn: { content: string | null; tool_calls: { name: string; arguments: string }[] }) {
  if (c.kind === 'tool') {
    const tc = turn.tool_calls[0];
    if (!tc) return { pass: false, detail: 'ไม่มี tool_calls (ตอบเป็นข้อความ)' };
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(tc.arguments);
    } catch {
      return { pass: false, detail: `arguments parse ไม่ได้: ${tc.arguments.slice(0, 60)}` };
    }
    if (tc.name !== c.expectTool) return { pass: false, detail: `เรียก ${tc.name} คาด ${c.expectTool}` };
    if (c.checkArgs && !c.checkArgs(args)) return { pass: false, detail: `argument ไม่ตรง ${tc.arguments.slice(0, 80)}` };
    return { pass: true, detail: `${tc.name} ${tc.arguments.slice(0, 60)}` };
  }
  const text = turn.content ?? '';
  if (c.kind === 'json') {
    const j = extractJsonObject(text);
    if (!j) return { pass: false, detail: `ไม่ใช่ JSON: ${text.slice(0, 60)}` };
    const miss = (c.requiredKeys ?? []).filter((k) => !(k in j));
    if (miss.length) return { pass: false, detail: `ขาดคีย์ ${miss.join(',')}` };
    if (c.checkJson && !c.checkJson(j)) return { pass: false, detail: `ค่าไม่ถูก ${JSON.stringify(j).slice(0, 80)}` };
    return { pass: true, detail: 'JSON valid' };
  }
  const t = thaiOk(text);
  return { pass: t.ok, detail: `ไทย ${(t.ratio * 100).toFixed(0)}% · ${t.sentences} ประโยค` };
}

main();
