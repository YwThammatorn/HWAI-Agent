import { readdirSync, readFileSync } from 'node:fs';
import type { FigmaSnapshot, SnapshotNode } from './node-index.ts';

/**
 * ════════════════════════════════════════════════════════════════════
 *  Local Snapshot — โหมดออฟไลน์เมื่อ Figma API ไม่พร้อมใช้ (เช่น 429 quota หมด)
 * ════════════════════════════════════════════════════════════════════
 *
 * ให้ผลเทียบเท่า fetchFigmaSnapshot(key, {fileKey, nodeId}) โดยตัด subtree
 * จากไฟล์ raw response ที่เก็บไว้แล้วใน materials/node_tree_responses/
 *
 *   จุดต่างจาก fetchFigmaSnapshot คือข้อมูลมาจากไฟล์ที่ดึงก่อนหน้า
 *   (ดึง 5 ต.ค. อาจต่างจากข้อมูลสดวันนี้) — ใช้สำหรับทดสอบ/พัฒนาเป็นหลัก
 */

export type LocalTreeTarget = { fileKey: string; nodeId: string; fileName: string };

/** โฟลเดอร์ default ที่เก็บ raw node tree responses (relative ต่อ cwd) */
export const DEFAULT_LOCAL_TREE_DIR = 'materials/node_tree_responses';

/** เดินต้นไม้หา node ด้วย id ตรง ๆ (ดึบเตล็ดจอ recursive) */
function findNodeById(node: SnapshotNode, id: string): SnapshotNode | undefined {
  if (!node || typeof node.id !== 'string') return undefined;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const hit = findNodeById(child, id);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * สร้าง FigmaSnapshot ของ subtree ที่ root เป็น nodeId ที่กำหนด จากไฟล์ local
 * รองรับรูปแบบไฟล์ทั้ง full-document ({name, document}) และแบบ ?ids= ({nodes})
 *
 * คืน undefined เมื่อไฟล์อ่านไม่ได้/ไม่ใช่ response ของ Figma/ไม่พบ nodeId ในไฟล์นั้น —
 * ผู้เรียกควรใช้เป็น "ลองแล้วลองไฟล์ถัดไป" ได้
 */
export function localSnapshotFromJsonFile(
  filePath: string,
  target: LocalTreeTarget,
): FigmaSnapshot | undefined {
  let rootDoc: SnapshotNode | undefined;
  let rawName = '';
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as {
      name?: string;
      document?: SnapshotNode;
      nodes?: Record<string, { document: SnapshotNode }>;
    };
    rawName = raw.name ?? '';
    rootDoc = raw.nodes && Object.keys(raw.nodes).length > 0
      ? (Object.values(raw.nodes)[0] as { document: SnapshotNode } | undefined)?.document
      : raw.document;
  } catch {
    return undefined; // อ่านไฟล์ไม่ได้ / ไม่ใช่ JSON — ลองไฟล์ถัดไปได้
  }
  if (!rootDoc) return undefined;

  const node = findNodeById(rootDoc, target.nodeId);
  if (!node) return undefined;

  return {
    fileKey: target.fileKey,
    fileName: rawName || target.fileName,
    rootNodeId: target.nodeId,
    document: node,
    fetchedAt: new Date().toISOString(),
    origin: 'file',
  };
}

/**
 * หา snapshot จากไฟล์ที่อยู่ในโฟลเดอร์ — ลองทุกไฟล์ .json เรียงตามชื่อ
 * ตัวแรกที่มี nodeId ที่ต้องการจะได้เป็นผล (ถ้าไม่มีเลย → undefined)
 */
export function localSnapshotFromDir(
  dirPath: string,
  target: LocalTreeTarget,
): { snapshot: FigmaSnapshot; filePath: string } | undefined {
  let files: string[];
  try {
    files = readdirSync(dirPath).filter((f) => f.toLowerCase().endsWith('.json')).sort();
  } catch {
    return undefined; // โฟลเดอร์ไม่มีจริง
  }
  for (const file of files) {
    const filePath = `${dirPath}/${file}`;
    const snapshot = localSnapshotFromJsonFile(filePath, target);
    if (snapshot) return { snapshot, filePath };
  }
  return undefined;
}

/** รายชื่อไฟล์ .json ในโฟลเดอร์ local snapshot (เรียงตามชื่อ) — โฟลเดอร์ไม่มี → [] */
export function listLocalSnapshotFiles(dirPath: string = DEFAULT_LOCAL_TREE_DIR): string[] {
  try {
    return readdirSync(dirPath).filter((f) => f.toLowerCase().endsWith('.json')).sort();
  } catch {
    return [];
  }
}

/** id ของ root node ในไฟล์ response (ใช้เมื่อผู้ใช้ไม่ระบุ node-id) — อ่านไม่ได้ → undefined */
export function localSnapshotRootId(filePath: string): string | undefined {
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as {
      document?: SnapshotNode;
      nodes?: Record<string, { document: SnapshotNode }>;
    };
    const doc = raw.nodes && Object.keys(raw.nodes).length > 0
      ? Object.values(raw.nodes)[0]?.document
      : raw.document;
    return typeof doc?.id === 'string' ? doc.id : undefined;
  } catch {
    return undefined;
  }
}
