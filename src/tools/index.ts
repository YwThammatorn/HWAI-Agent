import type { AgentTool } from './tool-types.ts';
import { listFramesTool } from './list-frames.ts';
import { searchNodesTool } from './search-nodes.ts';
import { getNodeTool } from './get-node.ts';
import { getChildrenTool } from './get-children.ts';
import { analyzeSpacingTool } from './analyze-spacing.ts';

/** 5 tools ที่ Criterion Agent มีสิทธิ์เรียก (ตาม guide §Phase 2 — เพิ่มเกณฑ์อื่นค่อยขยาย) */
export const CRITERION_AGENT_TOOLS: AgentTool[] = [
  listFramesTool,
  searchNodesTool,
  getNodeTool,
  getChildrenTool,
  analyzeSpacingTool,
];

/** แผนที่ชื่อ tool → tool เพื่อหาเร็วตอน loop เรียก */
export const TOOLS_BY_NAME = new Map(CRITERION_AGENT_TOOLS.map((t) => [t.name, t]));

export type { AgentTool } from './tool-types.ts';
export { ALIGN_TOLERANCE_PX } from './tool-types.ts';
export type { SpacingAnalysis, SpacingReport } from './tool-types.ts';
export { listFramesTool, searchNodesTool, getNodeTool, getChildrenTool, analyzeSpacingTool };
