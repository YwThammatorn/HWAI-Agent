import type { NodeIndex, NodeRecord } from '../../main/adapter/node-index.ts';
import type { AgentTool } from './tool-types.ts';

/**
 * search_nodes() — ค้นหา Nodes ตาม Type, Name, Frame
 * ทุกเงื่อนไขเป็น optional แต่ต้องระบุอย่างน้อย 1 อย่าง กันเผลอลากมาทั้งต้นไม้
 */
export const searchNodesTool: AgentTool = {
  name: 'search_nodes',
  description:
    'ค้นหา nodes ในไฟล์ทั้งหมดด้วยเงื่อนไข เช่น ชนิด (FRAME/TEXT/RECTANGLE/GROUP…), ' +
    'ชื่อ (ค้นแบบมีคำอยู่ข้างใน ไม่ case-sensitive) หรือกรองให้เฉพาะ node ที่อยู่ในหน้าจอ (frame) ที่ระบุ ' +
    'ให้คืน id, ชื่อ, ชนิด, ขนาด และหน้าจอที่อยู่ — ต้องใส่เงื่อนไขอย่างน้อย 1 อย่าง',
  parameters: {
    type: 'object',
    properties: {
      type: { type: 'string', description: 'ชนิด node ที่ต้องการ ตรงตัว case-sensitive เช่น TEXT, FRAME' },
      name: { type: 'string', description: 'ข้อความที่ต้องมีอยู่ในชื่อ node (substring, ไม่ case-sensitive)' },
      frame: { type: 'string', description: 'node id ของหน้าจอที่จะจำกัดการค้นให้อยู่ข้างใน' },
      text_contains: {
        type: 'string',
        description: 'ข้อความที่ต้องมีอยู่ในเนื้อความ node ชนิด TEXT (substring, ไม่ case-sensitive)',
      },
      limit: { type: 'number', description: 'จำนวนผลสูงสุด (default 20, สูงสุด 50)' },
    },
    required: [],
  },
  execute(index: NodeIndex, args: Record<string, unknown>): unknown {
    const type = typeof args.type === 'string' ? args.type.toUpperCase() : undefined;
    const name = typeof args.name === 'string' ? args.name.toLowerCase() : undefined;
    const text = typeof args.text_contains === 'string' ? args.text_contains.toLowerCase() : undefined;
    const frame = typeof args.frame === 'string' ? args.frame : undefined;
    const limit = Math.min(Math.max(Number(args.limit ?? 20) || 20, 1), 50);

    if (!type && !name && !text && !frame) {
      return { error: 'ต้องระบุเงื่อนไขอย่างน้อย 1 อย่าง (type / name / text_contains / frame)' };
    }
    if (frame && !index.nodes.has(frame)) {
      return { error: `ไม่พบ node id "${frame}" ในสแนปชอต` };
    }

    const matches: object[] = [];
    let scanned = 0;
    for (const node of index.nodes.values()) {
      scanned++;
      if (matches.length >= limit) break;
      if (type && node.type !== type) continue;
      if (name && !node.name.toLowerCase().includes(name)) continue;
      if (text) {
        if (node.type !== 'TEXT' || !node.characters) continue;
        if (!node.characters.toLowerCase().includes(text)) continue;
      }
      if (frame && node.frameId !== frame) continue;
      matches.push(serializeNode(node));
    }

    return {
      query: { type, name, text_contains: text, frame },
      matches_found: matches.length,
      total_nodes_scanned: scanned,
      nodes: matches,
    };
  },
};

/** รูปแบบ node ที่ส่งกลับให้โมเดล — กะทัดรัด มี id ที่ถูกต้องพองามสำหรับ evidence */
export function serializeNode(node: NodeRecord): {
  id: string;
  name: string;
  type: string;
  frame_id?: string;
  size?: string;
  child_count: number;
  layout_mode?: string;
  items_spacing?: number;
} {
  return {
    id: node.id,
    name: node.name,
    type: node.type,
    frame_id: node.frameId,
    size: node.bbox ? `${node.bbox.w}×${node.bbox.h}` : undefined,
    child_count: node.childCount,
    layout_mode: node.layoutMode,
    items_spacing: node.itemSpacing,
  };
}
