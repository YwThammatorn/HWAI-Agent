import { parseFigmaUrl } from './figma-api.ts';
import { fetchFigmaSnapshot, type FigmaSnapshot } from './node-index.ts';
import { basename } from 'node:path';
import {
  DEFAULT_LOCAL_TREE_DIR,
  listLocalSnapshotFiles,
  localSnapshotFromDir,
  localSnapshotFromJsonFile,
  localSnapshotRootId,
} from './local-snapshot.ts';

/**
 * โหลด FigmaSnapshot จาก Figma URL — ใช้ร่วมกันระหว่าง web server และ CLI (c4-demo)
 *
 * ลำดับ:
 *   1. ระบุ localFile → อ่านจากไฟล์นั้น (โหมดออฟไลน์ ไม่เรียก API)
 *   2. มี apiKey → ดึงจาก Figma API ครั้งเดียว ถ้า API ตอบผิดพลาด (เช่น 429)
 *      ให้ fallback ไปหา subtree ที่ node-id ตรงกันใน localDir
 *   3. ไม่มี apiKey → ลองหาใน localDir ก่อน ไม่พบจึงแจ้งให้ตั้ง FIGMA_API_KEY
 */
export type SnapshotRequest = {
  url: string;
  /** node id ที่บังคับ (รูปแบบ "1-2" หรือ "1:2") — ไม่ระบุใช้ค่าจาก URL */
  nodeId?: string;
  apiKey?: string;
  localFile?: string;
  localDir?: string;
};

export type LoadedSnapshot = {
  snapshot: FigmaSnapshot;
  /** หมายเหตุสำหรับ trace — เช่น ใช้ fallback จากไฟล์ local */
  notes: string[];
};

export async function loadSnapshot(req: SnapshotRequest): Promise<LoadedSnapshot> {
  const parsed = parseFigmaUrl(req.url);
  if (req.nodeId) parsed.nodeId = req.nodeId.replace(/-/g, ':');
  const localDir = req.localDir ?? DEFAULT_LOCAL_TREE_DIR;
  const notes: string[] = [];

  if (req.localFile) {
    const offline = localSnapshotFromJsonFile(req.localFile, parsed);
    if (!offline) {
      throw new Error(
        `ไม่พบ node ${parsed.nodeId} ในไฟล์ ${req.localFile} (หรือไฟล์ไม่ใช่ response ของ Figma)`,
      );
    }
    notes.push(`โหมดออฟไลน์: subtree ${parsed.nodeId} จากไฟล์ ${req.localFile}`);
    return { snapshot: offline, notes };
  }

  if (!req.apiKey) {
    const fallback = localSnapshotFromDir(localDir, parsed);
    if (!fallback) {
      throw new Error(
        `ต้องตั้ง FIGMA_API_KEY (หรือวางไฟล์ node tree ของ ${parsed.nodeId} ไว้ใน ${localDir}/)`,
      );
    }
    notes.push(`ไม่มี FIGMA_API_KEY — ใช้ subtree ${parsed.nodeId} จาก ${fallback.filePath}`);
    return { snapshot: fallback.snapshot, notes };
  }

  try {
    const snapshot = await fetchFigmaSnapshot(req.apiKey, parsed);
    return { snapshot, notes };
  } catch (err) {
    // Figma API ไม่พร้อมใช้ (เช่น 429 quota หมด) — fallback ออฟไลน์จากไฟล์ที่เก็บไว้
    const fallback = localSnapshotFromDir(localDir, parsed);
    if (!fallback) throw err;
    notes.push(
      `Figma API ตอบผิดพลาด (${(err as Error).message.split('\n')[0]}) → ใช้ subtree ${parsed.nodeId} จาก ${fallback.filePath} ` +
        `(origin: file — ไม่ใช่ข้อมูลสด)`,
    );
    return { snapshot: fallback.snapshot, notes };
  }
}

/**
 * โหลด snapshot จากไฟล์ใน localDir โดยเลือกด้วยชื่อไฟล์ (ไม่เรียก Figma API) — ใช้กับโหมด "local" ของ web UI
 * - fileName ต้องเป็นชื่อไฟล์ .json ที่อยู่ในโฟลเดอร์จริง (กัน path traversal)
 * - nodeId ไม่ระบุ → ใช้ root node ของไฟล์
 */
export function loadLocalSnapshot(req: {
  fileName: string;
  nodeId?: string;
  localDir?: string;
}): LoadedSnapshot {
  const localDir = req.localDir ?? DEFAULT_LOCAL_TREE_DIR;
  const name = basename(req.fileName ?? '');
  if (!name || name !== req.fileName || !listLocalSnapshotFiles(localDir).includes(name)) {
    throw new Error(`ไม่พบไฟล์ local snapshot "${req.fileName}" ใน ${localDir}/`);
  }
  const filePath = `${localDir}/${name}`;
  const nodeId = req.nodeId?.trim()
    ? req.nodeId.trim().replace(/-/g, ':')
    : localSnapshotRootId(filePath);
  if (!nodeId) throw new Error(`อ่าน root node จากไฟล์ ${name} ไม่ได้ (ไม่ใช่ response ของ Figma?)`);
  const snapshot = localSnapshotFromJsonFile(filePath, {
    fileKey: `local-${name}`,
    nodeId,
    fileName: name.replace(/\.json$/i, ''),
  });
  if (!snapshot) throw new Error(`ไม่พบ node ${nodeId} ในไฟล์ ${name}`);
  return { snapshot, notes: [`โหมด local snapshot: node ${nodeId} จากไฟล์ ${name}`] };
}
