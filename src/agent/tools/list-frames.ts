import type { NodeIndex } from '../../main/adapter/node-index.ts';
import type { AgentTool } from './tool-types.ts';

/**
 * list_frames() — แสดง Frames (top-level screens) ที่ตรวจได้ทั้งหมด
 * หน้าที่ตาม guide §Phase 2 ตาราง tool
 */
export const listFramesTool: AgentTool = {
  name: 'list_frames',
  description:
    'แสดงรายการหน้าจอ (top-level frames/screens) ที่ตรวจได้ทั้งหมดในไฟล์ Figma พร้อมขนาด ' +
    'ใช้ตัวแรกของการตรวจเพื่อวางแผนว่าจะสืบค้นหน้าจอไหน',
  parameters: { type: 'object', properties: {}, required: [] },
  execute(index: NodeIndex): unknown {
    const frames = index.frames
      .map((id) => index.nodes.get(id))
      .filter((f): f is NonNullable<typeof f> => !!f)
      .sort((a, b) => {
        const ay = a.bbox?.y ?? 0;
        const by = b.bbox?.y ?? 0;
        if (Math.abs(ay - by) > 1) return ay - by;
        return (a.bbox?.x ?? 0) - (b.bbox?.x ?? 0);
      })
      .map((f) => ({
        id: f.id,
        name: f.name,
        size: f.bbox ? `${f.bbox.w}×${f.bbox.h}` : 'unknown',
        child_count: f.childCount,
        has_auto_layout: (f.layoutMode ?? 'NONE') !== 'NONE',
      }));
    return { total_frames: frames.length, frames };
  },
};
