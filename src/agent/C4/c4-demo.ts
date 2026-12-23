import { buildNodeIndex, snapshotFromJsonFile } from '../../main/adapter/node-index.ts';
import { loadSnapshot } from '../../main/adapter/snapshot-loader.ts';
import { C4_CRITERION, levelToPoints, c4ResultToCriterionScore } from './c4-layout-agent.ts';
import { runC4LayoutAgent } from './c4-layout-agent.ts';
import { createAgentLlmFromEnv } from './llm-config.ts';
import { GuardedAgentLLM } from './guarded-llm.ts';
import { anonymizeSnapshot } from '../../main/anonymize.ts';
import type { LlmExchange } from './llm-client.ts';
import type { NodeIndex, FigmaSnapshot } from '../../main/adapter/node-index.ts';
import { nodeDescriptor } from '../../main/adapter/node-index.ts';

/**
 * ════════════════════════════════════════════════════════════════════
 *  CLI — รัน Criterion Agent C4 ครบวงจร (Phase 3–4)
 * ════════════════════════════════════════════════════════════════════
 *
 *   node --experimental-strip-types src/agents/c4-demo.ts \
 *       --snapshot materials/node_tree_responses/uxui_final_project_NodeTree.json \
 *       [--student="6501234:สมชาย ใจดี"]   # ชื่อ/รหัสที่ต้องกันไม่ให้หลุดไปกับ request
 *
 * หรือจาก Figma URL (ต้องมี FIGMA_API_KEY + GROQ_API_KEY):
 *
 *   node --experimental-strip-types src/agents/c4-demo.ts \
 *       --url="https://www.figma.com/design/<key>/<name>?node-id=0-1"
 *
 *   # โหมดออฟไลน์ — Figma หมด quota (429) หรือไม่มี key:
 *   # รันด้วยคำสั่งเดิมได้เลย ถ้ามีไฟล์ raw response เก็บไว้ใน
 *   # materials/node_tree_responses/ ระบบจะ fallback ไปไฟล์นั้นอัตโนมัติ
 *   # (ตัดเอา subtree ตาม node-id ใน URL) หรือชี้ไฟล์เองด้วย --local:
 *
 *   node --experimental-strip-types src/agents/c4-demo.ts \
 *       --url="https://www.figma.com/design/<key>/<name>?node-id=2-13" \
 *       --local materials/node_tree_responses/HWAI_test_66010123_NodeTree.json
 *
 * ดู request-response ระหว่างเครื่องเรากับโมเดล (ไว้ debug เช่น ทำไมโมเดลไม่เรียก submit_result):
 *   ใส่ --log-llm=true → หลังตรวจเสร็จ บันทึก materials/evaluation_result/llm-log-<ชื่อ>-<timestamp>.json
 *   เก็บทุก request ที่ยิงจริง (รวม retry/error): messages, tools, tool_choice และ response ดิบ
 *   (content, tool_calls, finish_reason, usage) — ไม่มี API key; ข้อมูลผ่านการถอดตัวตนแล้ว
 *
 * ผลลัพธ์: พิมพ์ผลตรวจ (level 0–3 + reason + evidence + coverage) และ
 * Tool Call Trace — บันทึกลง materials/evaluation_result/c4-result-*.json
 */

function argValue(flag: string): string | undefined {
  // รูปแบบมาตรฐาน: `--flag=value` เท่านั้น
  const prefix = `${flag}=`;
  const arg = process.argv.slice(2).find((a) => a.startsWith(prefix));
  return arg === undefined ? undefined : arg.slice(prefix.length);
}

async function main(): Promise<void> {
  try {
    await run();
  } catch (err) {
    console.error(`\n❌ รันไม่สำเร็จ: ${(err as Error).message}`);
    if ((err as Error).message.includes('404')) {
      console.error('   → Figma ตอบว่าไฟล์ไม่พร้อมใช้: ตรวจว่าไฟล์เปิด "Anyone with the link → can view" และ FIGMA_API_KEY ยังมีสิทธิ์ (token ไม่หมดอายุ)');
    } else if ((err as Error).message.includes('node-id')) {
      console.error('   → URL ต้องมี ?node-id=X-Y — คลิกเลือก frame แล้วคลิกขวา Copy link to selection');
    }
    process.exitCode = 1;
  }
}

/** สรุปทีละ request สำหรับกวาดตา: finish_reason, จำนวน tool_calls, ความยาว content, usage */
function summarizeExchange(e: LlmExchange) {
  const r = e.response as
    | { choices?: { finish_reason?: string; message?: { content?: string | null; tool_calls?: { function?: { name?: string } }[] } }[]; usage?: unknown }
    | undefined;
  const choice = r && typeof r === 'object' ? r.choices?.[0] : undefined;
  return {
    seq: e.seq,
    status: e.status,
    duration_ms: e.duration_ms,
    finish_reason: choice?.finish_reason ?? null,
    tool_calls: (choice?.message?.tool_calls ?? []).map((t) => t.function?.name ?? '?'),
    content_chars: choice?.message?.content?.length ?? 0,
    usage: r && typeof r === 'object' ? (r.usage ?? null) : null,
    error: e.error,
  };
}

async function writeLlmLog(exchanges: LlmExchange[], llmName: string, nameBase: string, timestamp: string): Promise<void> {
  const fs = await import('node:fs');
  fs.mkdirSync('materials/evaluation_llm_log', { recursive: true });
  const path = `materials/evaluation_llm_log/llm-log-${nameBase}-${timestamp}.json`;
  const log = {
    generated_at: new Date().toISOString(),
    llm: llmName,
    note: 'ข้อมูลผ่านการถอดตัวตนแล้ว — ไม่มี API key; request = body ที่ส่งจริง, response = ดิบจาก server',
    requests: exchanges.length,
    summary: exchanges.map(summarizeExchange),
    exchanges,
  };
  fs.writeFileSync(path, JSON.stringify(log, null, 2), 'utf8');
  console.log(`🧾 บันทึก LLM log (${exchanges.length} request): ${path}`);
}

async function run(): Promise<void> {
  const snapshotPath = argValue('--snapshot');
  const figmaUrl = argValue('--url');
  const forcedNodeId = argValue('--node');
  const model = argValue('--model') ?? 'qwen/qwen3.8-27b';
  const rawMax = argValue('--max-tool-calls');
  const maxToolCalls = rawMax === undefined ? Number(process.env.AGENT_MAX_TOOL_CALLS) || 8 : Math.floor(Number(rawMax));
  if (!Number.isFinite(maxToolCalls) || maxToolCalls < 1) {
    throw new Error(`--max-tool-calls ต้องเป็นจำนวนเต็ม >= 1 (ได้ "${rawMax}")`);
  }

  // ── 1. โหลด snapshot ──
  let snapshot: FigmaSnapshot;
  if (snapshotPath) {
    snapshot = snapshotFromJsonFile(snapshotPath);
    console.log(`📷 โหลด snapshot จากไฟล์: ${snapshotPath}`);
  } else if (figmaUrl) {
    const loaded = await loadSnapshot({
      url: figmaUrl,
      nodeId: forcedNodeId,
      apiKey: process.env.FIGMA_API_KEY,
      localFile: argValue('--local'),
    });
    for (const note of loaded.notes) console.warn(`⚠️ ${note}`);
    snapshot = loaded.snapshot;
  } else {
    console.error('ต้องใส่ --snapshot=<path> หรือ --url=<figma-url> (ใส่ --local=<path> คู่กับ --url เพื่อโหมดออฟไลน์)');
    process.exit(1);
  }

  // ── 2. ต้องมี GROQ_API_KEY ──
  const logLlm = argValue('--log-llm');
  if (logLlm !== undefined && logLlm !== 'true' && logLlm !== 'false') {
    throw new Error(`--log-llm ต้องเป็น true หรือ false (ได้ "${logLlm}")`);
  }
  const exchanges: LlmExchange[] = [];
  const baseLlm = createAgentLlmFromEnv(
    process.env,
    argValue('--model'),
    logLlm === 'true' ? { onExchange: (e) => exchanges.push(e) } : {},
  );

  // ── ผ่านชั้นถอดตัวตน + guard เดียวกับ agentGrade (web) เพื่อให้สองทางพฤติกรรมตรงกัน ──
  // ระบุชื่อ/รหัสที่ต้องกันได้ด้วย --student="<id>:<name>" (ใส่ซ้ำได้หลายคน)
  const students = process.argv
    .filter((a) => a.startsWith('--student='))
    .map((a) => a.slice('--student='.length))
    .map((v) => {
      const [id, ...rest] = v.split(':');
      return { id: id.trim(), name: rest.join(':').trim(), email: '' };
    });
  const { snapshot: safeSnapshot, forbidden } = anonymizeSnapshot(snapshot, { students });
  console.log(`🔒 ถอดตัวตนแล้ว — กันสตริงต้องห้าม ${forbidden.length} รายการ`);
  for (const f of forbidden) console.log(`   - ${JSON.stringify(f)}`);

  const index: NodeIndex = buildNodeIndex(safeSnapshot);
  console.log(
    `🗂️  Node Index: ${index.nodes.size} nodes · ${index.frames.length} หน้าจอ · duplicates ${index.duplicates.length}`,
  );

  // ── 3. รัน agent ──
  const llm = new GuardedAgentLLM(baseLlm, forbidden);
  console.log(`🤖 รัน Criterion Agent C4 (${llm.name}) — ขีดจำกัด ${maxToolCalls} tool calls`);
  const started = Date.now();

  // ชื่อไฟล์ผลลัพธ์ — แตกจาก snapshot.fileName เอง (ได้ทั้ง --snapshot และ --url) ไม่แตกจาก URL ดิบ
  // เพราะ ?node-id= ท้าย URL มีเครื่องหมาย ? ซึ่งเป็นอักขระที่ห้ามอยู่ในชื่อไฟล์บน Windows (เดิมพังที่จุดนี้)
  const nameBase = (snapshot.fileName || 'figma')
    .replace(/\.json$/i, '')
    .replace(/[\\/:*?"<>|]/g, '_') // ตัดอักขระห้ามใส่ชื่อไฟล์บน Windows
    .slice(0, 40);
  // timestamp กันรันหลายรอบแล้วไฟล์เขียนทับกัน — ใช้เวลาท้องถิ่นไทย GMT+7 ไม่ยึดรัฐเครื่อง (เช่นเครื่อง set UTC ก็ยังได้เวลาไทย)
  // เช่น ขณะนี้ 12:34:56 UTC → timestamp = 2026-10-15T19-34-56
  const timestamp = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().replace(/[:.]/g, '-').slice(0, 19);

  let result: Awaited<ReturnType<typeof runC4LayoutAgent>>;
  try {
    result = await runC4LayoutAgent(safeSnapshot, llm, { maxToolCalls });
  } finally {
    // เขียน log แม้ agent พัง (เช่น endpoint ล่ม) เพราะตอนนั้นเป็นตอนที่ต้องใช้ดูมากที่สุด
    if (logLlm === 'true') await writeLlmLog(exchanges, llm.name, nameBase, timestamp);
  }

  // ── 4. พิมพ์ผล ──
  const elapsed = Date.now() - started;
  console.log('\n═══════════════ ผลตรวจ C4 ═══════════════');
  console.log(`  criterion_id:   ${result.criterion_id}`);
  console.log(`  level:          ${result.level ?? '(ยังไม่สรุป)'}`);
  if (result.level !== undefined) {
    console.log(`  คะแนน: ${levelToPoints(result.level)} / ${10} คะแนน`);
  }
  console.log(`  status:         ${result.status}`);
  console.log(`  เกณฑ์:           ${C4_CRITERION.name.split('\n')[0]}`);
  console.log(`  reason:         ${result.reason}`);
  console.log(`  coverage:       ${result.coverage.frames_inspected}/${result.coverage.frames_total} หน้าจอ`);
  console.log(`  เวลาที่ใช้:        ${(elapsed / 1000).toFixed(1)} วินาที`);
  const u = llm.usageSummary();
  if (u) {
    // log บนหน้าจอเท่านั้น — ไม่บันทึกลงไฟล์รายงาน
    console.log(
      `  📊 ใช้ LLM: ${u.requests} request (สำเร็จ ${u.succeeded} · 429 ${u.rateLimited} · error อื่น ${u.otherErrors})` +
        ` | token ที่สำเร็จ input ${u.inputTokens} · output ${u.outputTokens} · รวม ${u.inputTokens + u.outputTokens}` +
        ` (request ที่ error ไม่มีค่า usage จึงไม่รวม)`,
    );
  }
  if (result.notes?.length) console.log(`  notes:          ${result.notes.join(' · ')}`);

  console.log('  evidence:');
  if (result.evidence.length === 0) console.log('    (ไม่มีหลักฐานที่ validate ผ่าน)');
  for (const ev of result.evidence) {
    console.log(
      `    - ${ev.property}${ev.observed_values ? ` = ${ev.observed_values.join(', ')} ${ev.unit ?? ''}` : ''} @ node ${ev.node_ids.map((id) => nodeDescriptor(index, id)).join(', ')}`,
    );
  }
  if (result.evidence_rejected.length > 0) {
    console.log('  evidence ที่ถูกตัด (validate ไม่ผ่าน):');
    for (const r of result.evidence_rejected) {
      console.log(`    - ${r.reason}`);
    }
  }

  console.log('  Tool Call Trace:');
  result.tool_calls.forEach((t, i) => {
    console.log(`    ${i + 1}. ${t.tool} ${JSON.stringify(t.args)} (${t.result_chars} ตัวอักษรกลับ)`); // eslint-disable-line
  });

  // ── 5. แปลงเป็น CriterionScore ของท่อหลักและบันทึกรายงาน ──
  const score = c4ResultToCriterionScore(result, index);
  const report = {
    generated_at: new Date().toISOString(),
    snapshot: { fileName: snapshot.fileName, fileKey: snapshot.fileKey, origin: snapshot.origin, rootNodeId: snapshot.rootNodeId },
    criterion: { id: C4_CRITERION.id, weight: C4_CRITERION.weight, max: C4_CRITERION.max, cloIds: C4_CRITERION.cloIds },
    result,
    criterion_score: score,
  };

  let outPath = argValue('--out');
  if (!outPath) {
    const fs = await import('node:fs');
    outPath = `materials/evaluation_result/c4-result-${nameBase}-${timestamp}.json`;
    fs.mkdirSync('materials/evaluation_result', { recursive: true }); // กันโฟลเดอร์หายเมื่อรันจากว่างหรือ cwd อื่น
  }
  const wf = await import('node:fs');
  wf.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
  console.log(`\n💾 บันทึกรายงาน: ${outPath}`);
}

await main();
