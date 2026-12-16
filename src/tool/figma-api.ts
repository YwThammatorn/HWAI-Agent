/**
 * Figma URL parser — การดึงข้อมูลจริงอยู่ที่ fetchFigmaSnapshot (node-index.ts)
 * และ loadSnapshot (snapshot-loader.ts)
 */

// ══════════════════════════════════════════════════════════════════
//  Figma URL Parser
// ══════════════════════════════════════════════════════════════════

export type ParsedFigmaUrl = {
  fileKey: string;
  nodeId: string;
  fileName: string;
};

/**
 * Parse Figma URL ได้ทั้งแบบ:
 *   https://www.figma.com/design/:key/:name?node-id=X-Y
 *   https://www.figma.com/file/:key/:name?node-id=X-Y
 *   https://www.figma.com/proto/:key/:name?node-id=X-Y
 */
export function parseFigmaUrl(url: string): ParsedFigmaUrl {
  const normalized = url.trim();

  // จับ pattern: /design/:key/:name หรือ /file/:key/:name
  const match = normalized.match(
    /figma\.com\/(?:design|file|proto)\/([a-zA-Z0-9]+)\/([^?/]+)/,
  );
  if (!match) {
    throw new Error(
      `URL ไม่ถูกต้อง — ต้องเป็น Figma URL ที่มีรูปแบบ https://www.figma.com/design/:key/:name`,
    );
  }

  const fileKey = match[1];
  const fileName = decodeURIComponent(match[2]);

  // จับ node-id (รองรับทั้ง format "0-1" และ "0:1")
  const nodeMatch = normalized.match(/[?&]node-id=([^&]+)/);
  if (!nodeMatch) {
    throw new Error(
      'URL ไม่มี node-id parameter — กรุณาใส่ ?node-id=X-Y ใน URL',
    );
  }

  // Figma URL ใช้ "-" คั่น แต่ API ใช้ ":"
  const nodeId = nodeMatch[1].replace(/-/g, ':');

  return { fileKey, nodeId, fileName };
}
