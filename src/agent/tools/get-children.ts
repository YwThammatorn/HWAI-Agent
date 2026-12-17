import type { NodeIndex, NodeRecord } from '../../main/adapter/node-index.ts';
import type { AgentTool } from './tool-types.ts';

/** จำกัดปริมาณข้อมูลที่ไหลเข้าโมเดล — ป้องกัน Agent โหลดทั้งต้นไม้เข้าหน้าต่างบริบท */
const MAX_NODES_IN_TREE = 80;

/**
 * get_children() — อ่านโครงสร้างลูกของ node ลึกตาม depth
 * ทุก node ในผลลัพธ์มี id ที่ใช้อ้างเป็น evidence ได้จริงจาก snapshot
 */
export const getChildrenTool: AgentTool = {
  name: 'get_children',
  description:
    'อ่านโครงสร้างลูกของ node หนึ่งตัวเรียงเป็นต้นไม้ (depth ลึกได้ถึง 5) แต่ละ node แสดง id, ชื่อ, ' +
    'ชนิด, ขนาด, auto layout และ itemSpacing — ใช้สำรวจว่าในหน้าจอมีองค์ประกอบอะไรเรียงอย่างไร ' +
    'ข้อควรรู้: ทุกฟิลด์ในผลลัพธ์เป็นค่าของ node id ที่อยู่ใน object เดียวกันเสมอ — ค่า item_spacing ' +
    'ที่ขึ้นใน children[] เป็นของ node ลูกตัวนั้น ไม่ใช่ของ parent ที่ถูกเรียก',
  parameters: {
    type: 'object',
    properties: {
      node_id: { type: 'string', description: 'node id ของหน้าจอหรือกลุ่มที่จะดูลูก' },
      depth: { type: 'number', description: 'ความลึกที่ต้องการ (1 ถึง 5, default 2)' },
    },
    required: ['node_id'],
  },
  execute(index: NodeIndex, args: Record<string, unknown>): unknown {
    const nodeId = typeof args.node_id === 'string' ? args.node_id : '';
    const depth = Math.min(Math.max(Math.floor(Number(args.depth ?? 2) || 2), 1), 5);
    if (!nodeId || !index.nodes.has(nodeId)) {
      return { error: `ไม่พบ node id "${nodeId || '(ว่าง)'}" ในสแนปชอต — ต้องได้ id จาก tool ก่อนหน้าเท่านั้น` };
    }

    let emitted = 0;
    let truncated = false;
    const build = (id: string, level: number): object => {
      if (emitted >= MAX_NODES_IN_TREE) {
        truncated = true;
        return { id, note: 'ตัดข้อมูล (เกินขีดจำกัด)' };
      }
      emitted++;
      const n = index.nodes.get(id)!;
      const childIds = n.childCount > 0
        ? [...index.nodes.values()].filter((c) => c.parentId === id).map((c) => c.id)
        : [];
      const out: Record<string, unknown> = serialize(n, level, depth);
      if (level < depth && childIds.length > 0) {
        out.children = childIds.map((cid) => build(cid, level + 1));
      }
      return out;
    };

    const tree = build(nodeId, 0);
    return {
      node_id: nodeId,
      depth,
      // กันการอ้างค่าของลูกให้ parent: ทุกฟิลด์เป็นของ node id ใน object เดียวกันเสมอ
      field_ownership: 'ทุกฟิลด์ใน object นี้เป็นค่าของ node id ที่ระบุใน object นั้นเท่านั้น — ค่าใน children[] เป็นของลูกแต่ละตัว ไม่ใช่ของ parent (node_id ด้านบน)',
      truncated,
      total_nodes_in_output: emitted,
      tree,
    };

    function serialize(n: NodeRecord, level: number, _maxDepth: number): Record<string, unknown> {
      return {
        id: n.id,
        name: n.name,
        type: n.type,
        size: n.bbox ? `${n.bbox.w}×${n.bbox.h}` : undefined,
        layout_mode: n.layoutMode,
        item_spacing: n.itemSpacing,
        padding: n.padding,
        child_count: n.childCount,
      };
    }
  },
};
