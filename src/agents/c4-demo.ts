import { buildNodeIndex, snapshotFromJsonFile, fetchFigmaSnapshot } from '../tool/node-index.ts';
import { parseFigmaUrl } from '../tool/figma-api.ts';
import { localSnapshotFromJsonFile, localSnapshotFromDir, DEFAULT_LOCAL_TREE_DIR } from '../tool/local-snapshot.ts';
import { C4_CRITERION, levelToPoints, c4ResultToCriterionScore } from './c4-layout-agent.ts';
import { runC4LayoutAgent } from './c4-layout-agent.ts';
import { GroqAgentLLM } from './llm-client.ts';
import type { NodeIndex, FigmaSnapshot } from '../tool/node-index.ts';
import { nodeDescriptor } from '../tool/node-index.ts';

/**
 * ════════════════════════════════════════════════════════════════════
 *  CLI — รัน Criterion Agent C4 ครบวงจร (Phase 3–4)
 * ════════════════════════════════════════════════════════════════════
 *
 *   node --experimental-strip-types src/agents/c4-demo.ts \
 *       --snapshot materials/node_tree_responses/uxui_final_project_NodeTree.json
 *
 * หรือจาก Figma URL (ต้องมี FIGMA_API_KEY + GROQ_API_KEY):
 *
 *   node --experimental-strip-types src/agents/c4-demo.ts \
 *       --url "https://www.figma.com/design/<key>/<name>?node-id=0-1"
 *
 *   # โหมดออฟไลน์ — Figma หมด quota (429) หรือไม่มี key:
 *   # รันด้วยคำสั่งเดิมได้เลย ถ้ามีไฟล์ raw response เก็บไว้ใน
 *   # materials/node_tree_responses/ ระบบจะ fallback ไปไฟล์นั้นอัตโนมัติ
 *   # (ตัดเอา subtree ตาม node-id ใน URL) หรือชี้ไฟล์เองด้วย --local:
 *
 *   node --experimental-strip-types src/agents/c4-demo.ts \
 *       --url "https://www.figma.com/design/<key>/<name>?node-id=2-13" \
 *       --local materials/node_tree_responses/HWAI_test_66010123_NodeTree.json
 *
 * ผลลัพธ์: พิมพ์ผลตรวจ (level 0–3 + reason + evidence + coverage) และ
 * Tool Call Trace — บันทึกลง materials/evaluation_result/c4-result-*.json
 */

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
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

async function run(): Promise<void> {
  const snapshotPath = argValue('--snapshot');
  const figmaUrl = argValue('--url');
  const forcedNodeId = argValue('--node');
  const model = argValue('--model') ?? 'qwen/qwen3.8-27b';
  const maxToolCalls = Number(argValue('--max-tool-calls') ?? 8) || 8;

  // ── 1. โหลด snapshot ──
  let snapshot: FigmaSnapshot;
  if (snapshotPath) {
    snapshot = snapshotFromJsonFile(snapshotPath);
    console.log(`📷 โหลด snapshot จากไฟล์: ${snapshotPath}`);
  } else if (figmaUrl) {
    const parsed = parseFigmaUrl(figmaUrl);
    if (forcedNodeId) parsed.nodeId = forcedNodeId.replace(/-/g, ':');
    const apiKey = process.env.FIGMA_API_KEY;
    const localFile = argValue('--local');

    if (localFile) {
      // ── โหมดออฟไลน์แบบชี้ไฟล์เอง ──
      // ต้องใช้คู่กับ --url เพื่อรับ nodeId — ตัด subtree จากไฟล์ local ตาม URL เดิม
      const offline = localSnapshotFromJsonFile(localFile, parsed);
      if (!offline) {
        throw new Error(`ไม่พบ node ${parsed.nodeId} ในไฟล์ ${localFile} (หรือไฟล์ไม่ใช่ response ของ Figma)`);
      }
      console.log(`📄 โหมดออฟไลน์ — โหลด subtree ${parsed.nodeId} จากไฟล์ local: ${localFile}`);
      snapshot = offline;
    } else if (!apiKey) {
      throw new Error('ต้องตั้ง FIGMA_API_KEY สำหรับโหมด --url (หรือใส่ --local <path> เพื่อใช้ต้นไม้จากไฟล์ใน materials/node_tree_responses/)');
    } else {
      console.log(`🎨 ดึงจาก Figma API: file ${parsed.fileKey}, node ${parsed.nodeId} (fetch ครั้งเดียว)`);
      try {
        snapshot = await fetchFigmaSnapshot(apiKey, parsed);
      } catch (err) {
        // Figma API ไม่พร้อมใช้ (เช่น 429 quota หมด) — fallback ออฟไลน์จากไฟล์ที่เก็บไว้
        // เลือกไฟล์ที่มี node-id ตาม URL จริงด้วย ไม่เดาไฟล์จากชื่อ
        const fallback = localSnapshotFromDir(DEFAULT_LOCAL_TREE_DIR, parsed);
        if (!fallback) throw err;
        console.warn(`⚠️ Figma API ตอบผิดพลาด: ${(err as Error).message.split('\n')[0]}`);
        console.warn(`   → สลับไปโหมดออฟไลน์: subtree ${parsed.nodeId} จาก ${fallback.filePath}`);
        console.warn(`   → หมายเหตุ: ข้อมูลมาจากไฟล์ที่ดึงก่อนหน้า (origin: file) ไม่ใช่ข้อมูลสด — ควรรันจริงผ่าน Figma API อีกครั้งเมื่อ quota กลับมา`);
        snapshot = fallback.snapshot;
      }
    }
  } else {
    console.error('ต้องใส่ --snapshot <path> หรือ --url <figma-url> (ใส่ --local <path> คู่กับ --url เพื่อโหมดออฟไลน์)');
    process.exit(1);
  }

  // ── 2. ต้องมี GROQ_API_KEY ──
  const groqKey = process.env.GROQ_API_KEY;
  if (!groqKey) throw new Error('ต้องตั้ง GROQ_API_KEY (ดู .env.example)');

  const index: NodeIndex = buildNodeIndex(snapshot);
  console.log(
    `🗂️  Node Index: ${index.nodes.size} nodes · ${index.frames.length} หน้าจอ · duplicates ${index.duplicates.length}`,
  );

  // ── 3. รัน agent ──
  const llm = new GroqAgentLLM(groqKey, model);
  console.log(`🤖 รัน Criterion Agent C4 (${llm.name}) — ขีดจำกัด ${maxToolCalls} tool calls`);
  const started = Date.now();

  const result = await runC4LayoutAgent(snapshot, llm, { maxToolCalls });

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
    // ใช้ชื่อไฟล์ — แตกจาก snapshot.fileName เอง (ได้ทั้ง --snapshot และ --url) ไม่แตกจาก URL ดิบ
    // เพราะ ?node-id= ท้าย URL มีเครื่องหมาย ? ซึ่งเป็นอักขระที่ห้ามอยู่ในชื่อไฟล์บน Windows (เดิมพังที่จุดนี้)
    const nameBase = (snapshot.fileName || 'figma')
      .replace(/\.json$/i, '')
      .replace(/[\\/:*?"<>|]/g, '_') // ตัดอักขระห้ามใส่ชื่อไฟล์บน Windows
      .slice(0, 40);
    // timestamp กันรันหลายรอบแล้วไฟล์เขียนทับกัน — ใช้เวลาท้องถิ่นไทย GMT+7 ไม่ยึดรัฐเครื่อง (เช่นเครื่อง set UTC ก็ยังได้เวลาไทย)
    // เช่น ขณะนี้ 12:34:56 UTC → timestamp = 2026-10-15T19-34-56
    const timestamp = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().replace(/[:.]/g, '-').slice(0, 19);
    outPath = `materials/evaluation_result/c4-result-${nameBase}-${timestamp}.json`;
    fs.mkdirSync('materials/evaluation_result', { recursive: true }); // กันโฟลเดอร์หายเมื่อรันจากว่างหรือ cwd อื่น
  }
  const wf = await import('node:fs');
  wf.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
  console.log(`\n💾 บันทึกรายงาน: ${outPath}`);
}

await main();
