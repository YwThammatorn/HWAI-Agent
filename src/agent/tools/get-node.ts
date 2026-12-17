import type { NodeIndex } from '../../main/adapter/node-index.ts';
import type { AgentTool } from './tool-types.ts';
import { serializeNode } from './search-nodes.ts';

/**
 * get_node() — อ่าน Properties ของ Node หนึ่งตัว
 * คืนรายละเอียดเชิง layout (bbox, auto layout, padding, font) ซึ่งเป็นหลักฐาน
 * ที่ implementation ใช้ตรวจ C4 ได้โดยตรง
 */
export const getNodeTool: AgentTool = {
  name: 'get_node',
  description:
    'อ่าน properties ของ node หนึ่งตัวจาก node id: ชื่อ, ชนิด, ตำแหน่ง/ขนาด, auto layout ' +
    '(layoutMode, itemSpacing, padding), การจัดวางแกนหลัก, font size และเนื้อความ (ถ้าเป็น TEXT) ' +
    'พร้อมรายชื่อลูกโดยตรง ข้อควรรู้: ค่าใน direct_children[] เป็นค่าของ node ลูกแต่ละตัว ' +
    'ไม่ใช่ค่าของ node ที่ถูกเรียก — ทุกฟิลด์เป็นค่าของ node id ที่อยู่ใน object เดียวกันเสมอ',
  parameters: {
    type: 'object',
    properties: {
      node_id: { type: 'string', description: 'node id จาก Figma เช่น "12:30"' },
    },
    required: ['node_id'],
  },
  execute(index: NodeIndex, args: Record<string, unknown>): unknown {
    const nodeId = typeof args.node_id === 'string' ? args.node_id : '';
    if (!nodeId || !index.nodes.has(nodeId)) {
      return { error: `ไม่พบ node id "${nodeId || '(ว่าง)'}" ในสแนปชอต — ต้องได้ id จาก tool ก่อนหน้าเท่านั้น` };
    }

    const node = index.nodes.get(nodeId)!;
    const parentId = index.parents.get(nodeId);
    const parent = parentId ? index.nodes.get(parentId) : undefined;
    const directChildren = [...index.nodes.values()]
      .filter((n) => n.parentId === nodeId)
      .map(serializeNode);

    return {
      ...serializeNode(node),
      bbox: node.bbox,
      padding: node.padding,
      primary_axis_align: node.primaryAxisAlignItems,
      counter_axis_align: node.counterAxisAlignItems,
      font_size_px: node.fontSizePx,
      characters: node.characters,
      parent: parent ? { id: parent.id, name: parent.name, type: parent.type } : undefined,
      direct_children: directChildren,
    };
  },
};
