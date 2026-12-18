import type { NodeIndex } from '../../main/adapter/node-index.ts';
import type { GapPair } from './geometry.ts';

/**
 * ════════════════════════════════════════════════════════════════════
 *  Phase 2 — Evidence Retrieval Tools (Agent_Criterion_Guide §Phase 2)
 * ════════════════════════════════════════════════════════════════════
 *
 * ชนิดข้อมูลร่วมของ tools ทั้ง 5 ตัว ที่ Agent เลือกเรียกเอง:
 *
 *   list_frames()       — แสดง Frames ที่ตรวจได้
 *   search_nodes()      — ค้นหา Nodes ตาม Type, Name, Frame
 *   get_node()          — อ่าน Properties ของ Node
 *   get_children()      — อ่านโครงสร้างลูก
 *   analyze_spacing()   — คำนวณระยะห่างและ Alignment
 *
 * ทุก tool ทำงานบน NodeIndex เท่านั้น (ไม่เรียก Figma API) และ
 * analyze_spacing **คำนวณด้วยโค้ด** จาก absoluteBoundingBox + Auto Layout
 * ไม่ใช่ให้ LLM คำนวณเอง (ตามข้อเสนอใน guide)
 */

/** คำอธิบาย tool ที่ส่งให้ LLM เลือกเรียก — parameters เป็น JSON Schema */
export type AgentTool = {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required: string[];
  };
  /** args มาจาก tool_call.arguments ของโมเดล — ต้อง validate ก่อนใช้เสมอ */
  execute(index: NodeIndex, args: Record<string, unknown>): unknown;
};

/** ผลรายหนึ่ง node ของ analyze_spacing */
export type SpacingReport = {
  node_id: string;
  /** ชื่อ node — เป็นตัวช่วยให้โมเดลตีความหลักฐาน */
  name?: string;
  /** autolayout = ใช้ itemSpacing จาก Figma โดยตรง · bbox = คำนวณจากพิกัดลูก */
  strategy: 'autolayout' | 'bbox' | 'empty';
  /** ระยะช่องว่างตามแกนหลัก (px) — autolayout: [itemSpacing] · bbox: ช่องไฟแนวตั้ง */
  gaps?: number[];
  /** ช่องไฟแนวนอน (px) — มีเฉพาะ strategy bbox */
  gapsH?: number[];
  /** ช่องไฟรายคู่ระหว่างลูก (from→to, axis v|h) — มีเฉพาะ strategy bbox; อ้าง node id ทั้งสองตัวเป็นหลักฐานได้ */
  pairs?: GapPair[];
  /** จำนวนคู่ทั้งหมดเมื่อ pairs ถูกตัด */
  pairs_total?: number;
  /** padding รอบขอบ (px) — มีเฉพาะผู้ที่กำหนดไว้ */
  padding?: { left: number; right: number; top: number; bottom: number };
  /** ค่าที่พบแยกกันหลายค่า (round ทศนิยม 1) — ค่ามากกว่า 1 ชุดคือจุดที่ต้องดู */
  distinct: { gaps: number[]; left: number[]; right: number[]; top: number[] };
  /** ช่องว่างเท่ากันหมดหรือไม่ (tolerance 1px) */
  evenly_spaced: boolean | null;
  anomalies: number;
};

/** ผลรวมของ analyze_spacing เมื่อส่งหลาย node */
export type SpacingAnalysis = {
  per_node: SpacingReport[];
  /** ค่า itemSpacing/ระยะห่างที่พบรวมกันทั้งหมด (ครอสเฟรม) */
  spacing_values_found: number[];
  /** จำนวน node ที่เจอ spacing ไม่สม่ำเสมอ */
  uneven_nodes: number;
};

/** tolerance ที่ยอมรับความคลาดเคลื่อนตำแหน่ง (px) */
export const ALIGN_TOLERANCE_PX = 1;
