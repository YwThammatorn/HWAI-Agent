/**
 * ════════════════════════════════════════════════════════════════════
 *  Phase 1 — Figma Node Tree Preparation (Agent_Criterion_Guide §Phase 1)
 * ════════════════════════════════════════════════════════════════════
 *
 * ดึงและเก็บ Snapshot จาก Figma API (raw JSON จาก GET /files) แล้วสร้าง
 * Node Index เพื่อให้ Agent ค้นหา Node ได้ **โดยไม่ต้องเรียก Figma API ซ้ำ**
 *
 * NodeIndex ครอบคลุมตาม spec ในไฟล์ guide:
 *   1. Map<nodeId, FigmaNode>      — ค้นหา Node ตาม ID ได้เร็ว
 *   2. Map<nodeId, parentId>       — ความสัมพันธ์ Parent–Child
 *   3. Map<nodeId, frameId>        — Node แต่ละตัวอยู่ใน "หน้าจอ" ไหน
 *   4. frames[]                    — top-level screens ที่ตรวจได้ทั้งหมด
 *
 * Properties ที่ index สกัดมาเป็นเฉพาะที่ Agent ตรวจจริง โดยเฉพาะ C4
 * (Layout, Spacing & Alignment): bbox, auto layout props, text style พื้นฐาน
 */

// ───────────────────── ชนิดข้อมูล snapshot (subset ของ Figma API) ─────────────────────

import { readFileSync } from 'node:fs';

export type FigmaColor = { r: number; g: number; b: number; a?: number };

export type FigmaPaint = { type: string; color?: FigmaColor; opacity?: number };

/** Node ดิบจาก Figma API — เก็บ fields ที่ Agent ใช้ */
export type SnapshotNode = {
  id: string;
  name: string;
  type: string;
  children?: SnapshotNode[];
  absoluteBoundingBox?: { x: number; y: number; width: number; height: number };
  // auto layout
  layoutMode?: 'NONE' | 'HORIZONTAL' | 'VERTICAL';
  itemSpacing?: number;
  paddingLeft?: number;
  paddingRight?: number;
  paddingTop?: number;
  paddingBottom?: number;
  primaryAxisAlignItems?: string; // MIN | MAX | CENTER | SPACE_BETWEEN
  counterAxisAlignItems?: string; // MIN | MAX | CENTER | BASELINE
  fills?: FigmaPaint[];
  style?: {
    fontFamily?: string;
    fontStyle?: string;
    fontWeight?: number;
    fontSize?: number;
    lineHeightPx?: number;
    letterSpacing?: number;
    textAlignHorizontal?: string;
  };
  characters?: string;
  visible?: boolean;
};

/** Snapshot = ผลตอบดิบของ GET /files — เก็บไว้ก่อนสร้าง index แล้วอ้างจากก้อนนี้เท่านั้น */
export type FigmaSnapshot = {
  fileKey: string;
  fileName: string;
  /** node id ที่ใช้เป็นจุดเริ่มตรวจ (จาก ?node-id= ของ URL) — 'document' ถ้าไม่ระบุ */
  rootNodeId: string;
  /** raw root node จาก response — ไม่แตะค่านี้หลังสร้าง index */
  document: SnapshotNode;
  fetchedAt: string;
  /** 'live' = ดึงจาก Figma API ตอนนี้ · 'file' = โหลดจากไฟล์ snapshot ที่เก็บไว้ */
  origin: 'live' | 'file';
};

// ───────────────────── NodeIndex ─────────────────────

/** ข้อมูลต่อ node หนึ่งตัวที่ index สกัดไว้ (flatten แล้ว) */
export type NodeRecord = {
  id: string;
  name: string;
  type: string;
  parentId?: string;
  /** id ของ top-level screen (frame) ที่ node นี้อยู่ข้างใน — ถ้า node เป็นหน้าจอเองจะชี้ตัวเอง */
  frameId?: string;
  bbox?: { x: number; y: number; w: number; h: number };
  layoutMode?: 'NONE' | 'HORIZONTAL' | 'VERTICAL';
  itemSpacing?: number;
  padding?: { left: number; right: number; top: number; bottom: number };
  primaryAxisAlignItems?: string;
  counterAxisAlignItems?: string;
  fontSizePx?: number;
  characters?: string;
  childCount: number;
};

/** โครงสร้างตาม guide — interface NodeIndex { nodes; parents; frameOf; frames } */
export type NodeIndex = {
  nodes: Map<string, NodeRecord>;
  parents: Map<string, string>;
  frameOf: Map<string, string>;
  frames: string[];
  /** id ที่เจอซ้ำระหว่างเดินต้นไม้ (ควรว่างเสมอ — เก็บไว้เพื่อตรวจสอบ) */
  duplicates: string[];
};

/** ขนาดขั้นต่ำที่นับเป็น "หน้าจอ" — ใช้เกณฑ์เดียวกับ src/tool/figma-api.ts (200x200) */
const MIN_SCREEN_DIMENSION = 200;

const SCREEN_TYPES = new Set(['FRAME', 'COMPONENT', 'SECTION', 'INSTANCE']);

/**
 * สร้าง NodeIndex จาก snapshot — เดินต้นไม้แบบ depth-first ครั้งเดียว
 *
 * ตรรกะการจัด "หน้าจอ" (screen frame):
 *   - node เป็น FRAME/COMPONENT/SECTION/INSTANCE ที่มี bbox และกว้าง+สูง ≥ 200px
 *   - ตัว "นอกสุด" คือหน้าจอ — node ย่อยที่เข้าเงื่อนไขแต่อยู่ข้างในหน้าจอแล้ว
 *     ไม่เพิ่มเป็นหน้าจออีก (แต่ยังถูก index เป็น node ปกติ)
 */
export function buildNodeIndex(snapshot: FigmaSnapshot): NodeIndex {
  const nodes = new Map<string, NodeRecord>();
  const parents = new Map<string, string>();
  const frameOf = new Map<string, string>();
  const frames: string[] = [];
  const duplicates: string[] = [];

  const visit = (node: SnapshotNode, parentId: string | undefined, containingFrame: string | undefined) => {
    if (!node || typeof node.id !== 'string' || node.id === '') return;
    if (nodes.has(node.id)) {
      duplicates.push(node.id);
      return;
    }

    const isScreen =
      SCREEN_TYPES.has(node.type) &&
      !!node.absoluteBoundingBox &&
      node.absoluteBoundingBox.width >= MIN_SCREEN_DIMENSION &&
      node.absoluteBoundingBox.height >= MIN_SCREEN_DIMENSION;

    // ถ้า node นี้เป็นหน้าจอและไม่ได้อยู่ข้างในหน้าจอไหนอยู่ก่อน → เป็น top-level ใหม่
    const myFrame = containingFrame ?? (isScreen ? node.id : undefined);
    if (myFrame && myFrame === node.id && isScreen && !containingFrame) {
      frames.push(node.id);
    }

    const hasPadding =
      node.paddingLeft !== undefined ||
      node.paddingRight !== undefined ||
      node.paddingTop !== undefined ||
      node.paddingBottom !== undefined;

    const record: NodeRecord = {
      id: node.id,
      name: node.name ?? '',
      type: node.type ?? 'UNKNOWN',
      parentId,
      frameId: myFrame,
      bbox: node.absoluteBoundingBox
        ? {
            x: node.absoluteBoundingBox.x,
            y: node.absoluteBoundingBox.y,
            w: node.absoluteBoundingBox.width,
            h: node.absoluteBoundingBox.height,
          }
        : undefined,
      layoutMode: node.layoutMode,
      itemSpacing: node.itemSpacing,
      padding: hasPadding
        ? {
            left: node.paddingLeft ?? 0,
            right: node.paddingRight ?? 0,
            top: node.paddingTop ?? 0,
            bottom: node.paddingBottom ?? 0,
          }
        : undefined,
      primaryAxisAlignItems: node.primaryAxisAlignItems,
      counterAxisAlignItems: node.counterAxisAlignItems,
      fontSizePx: node.style?.fontSize,
      characters: node.type === 'TEXT' ? node.characters : undefined,
      childCount: node.children?.length ?? 0,
    };
    nodes.set(node.id, record);
    if (parentId) parents.set(node.id, parentId);
    if (myFrame) frameOf.set(node.id, myFrame);

    if (node.children) {
      for (const child of node.children) {
        visit(child, node.id, myFrame);
      }
    }
  };

  visit(snapshot.document, undefined, undefined);

  return { nodes, parents, frameOf, frames, duplicates };
}

// ───────────────────── โหลด snapshot ─────────────────────

/**
 * โหลด snapshot จากไฟล์ JSON ที่เก็บ raw response ของ GET /files เอาไว้
 * ใช้ได้ทั้งรูปแบบ full-document ({document, name, ...}) และแบบ ?ids= ({nodes: {...}})
 */
export function snapshotFromJsonFile(
  filePath: string,
  opts: { fileKey?: string } = {},
): FigmaSnapshot {
  const raw = JSON.parse(readFileSync(filePath, 'utf8')) as {
    name?: string;
    document?: SnapshotNode;
    nodes?: Record<string, { document: SnapshotNode }>;
  };

  if (raw.nodes && Object.keys(raw.nodes).length > 0) {
    const [id, entry] = Object.entries(raw.nodes)[0] as [string, { document: SnapshotNode }];
    return {
      fileKey: opts.fileKey ?? '',
      fileName: raw.name ?? '',
      rootNodeId: id,
      document: entry.document,
      fetchedAt: new Date().toISOString(),
      origin: 'file',
    };
  }

  if (!raw.document) {
    throw new Error(`ไฟล์ ${filePath} ไม่ใช่ Figma files response (ไม่มี document / nodes)`);
  }

  return {
    fileKey: opts.fileKey ?? '',
    fileName: raw.name ?? '',
    rootNodeId: raw.document.id ?? 'document',
    document: raw.document,
    fetchedAt: new Date().toISOString(),
    origin: 'file',
  };
}

/**
 * คืนเส้นทางลำดับชั้นของ node เป็นข้อความจาก "บนสุด → ตัวเอง"
 * เช่น "Nav -> Container -> Container" — ข้าม DOCUMENT/CANVAS ออก
 * ใช้แสดงกำกับหลังชื่อ node ใน evidence เพื่อให้อาจารย์แกะที่ตั้งได้ทันที
 */
export function nodePath(index: NodeIndex, id: string): string {
  const chain: string[] = [];
  let cur: string | undefined = id;
  while (cur) {
    const n = index.nodes.get(cur);
    if (!n) break;
    if (n.type !== 'DOCUMENT' && n.type !== 'CANVAS') {
      chain.unshift(n.name || n.type);
    }
    cur = index.parents.get(cur);
  }
  return chain.join(' -> ');
}

/** descriptor หนึ่ง node: "2:17 (Container, Nav -> Container -> Container)" — ถ้าเป็น top-level (ไม่มีบรรพบุรุษนอกจาก root) แสดงแค่ชื่อเดียว: "2:14 (Nav)" */
export function nodeDescriptor(index: NodeIndex, id: string): string {
  const n = index.nodes.get(id);
  const name = n?.name ?? '?';
  const path = nodePath(index, id);
  // path รวมชื่อตัวเองเป็นปลายสุด — ถ้าเหลือแค่ตัวเอง = เป็น top-level ไม่ต้องซ้ำชื่อ
  const hasAncestors = path !== name;
  return hasAncestors
    ? `${id} (${name}, ${path})`
    : `${id} (${name})`;
}

/**
 * ดึง snapshot สดจาก Figma API — ใช้ endpoint เดียวกับ src/tool/figma-api.ts:
 *   GET /v1/files/:key?ids=:nodeId&depth=10
 * คืน raw JSON พร้อมกัน (เก็บก่อนสร้าง index — ระบบไม่เรียก API ซ้ำ)
 */
export async function fetchFigmaSnapshot(
  apiKey: string,
  parsed: { fileKey: string; nodeId: string; fileName: string },
): Promise<FigmaSnapshot> {
  const fileUrl = `https://api.figma.com/v1/files/${parsed.fileKey}?ids=${encodeURIComponent(parsed.nodeId)}&depth=10`;
  const res = await fetch(fileUrl, { headers: { 'X-Figma-Token': apiKey } });
  if (!res.ok) {
    throw new Error(`Figma API ตอบ ${res.status}: ${await res.text()}`);
  }
  const raw = (await res.json()) as {
    name?: string;
    document?: SnapshotNode;
    nodes?: Record<string, { document: SnapshotNode }>;
    err?: string;
  };
  if (raw.err) throw new Error(`Figma API error: ${raw.err}`);

  let rootNode: SnapshotNode;
  if (raw.nodes && raw.nodes[parsed.nodeId]) {
    rootNode = raw.nodes[parsed.nodeId].document;
  } else if (raw.document) {
    rootNode = raw.document;
  } else {
    throw new Error(`ไม่พบ node ${parsed.nodeId} ในไฟล์ Figma`);
  }

  return {
    fileKey: parsed.fileKey,
    fileName: raw.name ?? parsed.fileName,
    rootNodeId: parsed.nodeId,
    document: rootNode,
    fetchedAt: new Date().toISOString(),
    origin: 'live',
  };
}
