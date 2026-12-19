import { buildNodeIndex, snapshotFromJsonFile, fetchFigmaSnapshot } from '../../main/adapter/node-index.ts';
import { parseFigmaUrl } from '../../main/adapter/figma-api.ts';
import { CRITERION_AGENT_TOOLS, TOOLS_BY_NAME } from '../tools/index.ts';
import type { NodeIndex, FigmaSnapshot } from '../../main/adapter/node-index.ts';

/**
 * ════════════════════════════════════════════════════════════════════
 *  Deliverable ของ Phase 1–2 (Agent_Criterion_Guide):
 *    "ทดสอบเรียก Tools ได้โดยไม่ต้องใช้ LLM และได้ผลลัพธ์ที่ตรวจสอบด้วยมือได้"
 *    "ส่ง Node ID แล้วดึง Node Properties และ Children กลับมาได้ โดยไม่ต้องเรียก
 *     Figma API เพิ่ม"
 * ════════════════════════════════════════════════════════════════════
 *
 * ใช้งาน (จากโฟลเดอร์ HWAI_Agent):
 *
 *   โหมดไฟล์ snapshot ที่เก็บไว้ (แนะนำ — ไม่ใช้เน็ต ไม่ใช้แกรมบั้ง):
 *     node --experimental-strip-types src/agents/c4-tools-demo.ts \
 *        --snapshot materials/node_tree_responses/uxui_final_project_NodeTree.json
 *
 *   โหมด Figma URL (ต้องมี FIGMA_API_KEY):
 *     FIGMA_API_KEY=figd_xxx node --experimental-strip-types \
 *        src/agents/c4-tools-demo.ts --url "https://www.figma.com/design/<key>/<name>?node-id=0-1"
 *        [--node 0-1]
 */

function argValue(flag: string): string | undefined {
  // รองรับทั้ง `--flag value` และ `--flag=value`
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag) return args[i + 1];
    if (args[i].startsWith(`${flag}=`)) return args[i].slice(flag.length + 1);
  }
  return undefined;
}

async function main(): Promise<void> {
  const snapshotPath = argValue('--snapshot');
  const figmaUrl = argValue('--url');
  const forcedNodeId = argValue('--node');

  let snapshot;
  if (snapshotPath) {
    snapshot = snapshotFromJsonFile(snapshotPath);
    console.log(`📷 โหลด snapshot จากไฟล์: ${snapshotPath}`);
  } else if (figmaUrl) {
    const apiKey = process.env.FIGMA_API_KEY;
    if (!apiKey) throw new Error('ต้องตั้ง FIGMA_API_KEY สำหรับโหมด --url');
    const parsed = parseFigmaUrl(figmaUrl);
    if (forcedNodeId) parsed.nodeId = forcedNodeId.replace(/-/g, ':');
    console.log(`🎨 ดึงจาก Figma API: file ${parsed.fileKey}, node ${parsed.nodeId} (fetch ครั้งเดียว)`);
    snapshot = await fetchFigmaSnapshot(apiKey, parsed);
  } else {
    console.error('ต้องใส่ --snapshot <path> หรือ --url <figma-url>');
    process.exit(1);
  }

  const index = buildNodeIndex(snapshot);
  demoTools(index, snapshot);
}

export function demoTools(index: NodeIndex, snapshot: FigmaSnapshot): void {
  console.log('═══ Phase 1 — Node Index ═══');
  console.log(`  จำนวน node ที่สกัดได้: ${index.nodes.size}`);
  console.log(`  หน้าจอ (top-level frames): ${index.frames.length}`);
  console.log(`  duplicate id: ${index.duplicates.length}`);
  const frames = index.frames.map((id) => index.nodes.get(id)!);
  for (const f of frames) {
    console.log(`    - ${f.id} "${f.name}" ${f.bbox ? `${f.bbox.w}×${f.bbox.h}` : ''} ลูก ${f.childCount}`);
  }

  console.log('═══ Phase 2 — Tools (ไม่ใช้ LLM) ═══');

  console.log('\n─ list_frames ─');
  console.log(JSON.stringify(TOOLS_BY_NAME.get('list_frames')!.execute(index, {}), null, 1));

  console.log('\n─ search_nodes {type: TEXT, limit: 5} ─');
  console.log(JSON.stringify(TOOLS_BY_NAME.get('search_nodes')!.execute(index, { type: 'TEXT', limit: 5 }), null, 1));

  const firstFrame = index.frames[0];
  if (firstFrame) {
    console.log(`\n─ get_node {node_id: "${firstFrame}"} ─`);
    console.log(JSON.stringify(TOOLS_BY_NAME.get('get_node')!.execute(index, { node_id: firstFrame }), null, 1));

    console.log(`\n─ get_children {node_id: "${firstFrame}", depth: 2} ─`);
    console.log(JSON.stringify(TOOLS_BY_NAME.get('get_children')!.execute(index, { node_id: firstFrame, depth: 2 }), null, 1).slice(0, 3000));

    console.log(`\n─ analyze_spacing {node_ids: ทุกหน้าจอ} ─`);
    console.log(JSON.stringify(TOOLS_BY_NAME.get('analyze_spacing')!.execute(index, { node_ids: index.frames }), null, 1));
  }

  console.log(`\n✅ ใช้ tools ทั้ง ${CRITERION_AGENT_TOOLS.length} ตัวสำเร็จ — อ่านจาก snapshot ที่สร้างไว้แล้วเท่านั้น (origin=${snapshot.origin}, fetchedAt=${snapshot.fetchedAt})`);
}

await main();
