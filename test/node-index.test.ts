import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildNodeIndex, nodePath, nodeDescriptor, type FigmaSnapshot, type SnapshotNode } from '../src/main/adapter/node-index.ts';

/** fixture ต้นไม้ที่คำนวณด้วยมือได้:
 *   SCREEN_A 0:1 360×640
 *     ├─ Row1 1:11 (x=24, y=80, w=312, h=100)
 *     ├─ Row2 1:12 (x=24, y=196, w=312, h=100)   ↳ gap 16 (แนวตั้ง)
 *     ├─ Row3 1:13 (x=24, y=312, w=312, h=100)   ↳ gap 16
 *     ├─ LABEL   1:14 TEXT "Hello"
 *     └─ GROUP
 *          └─ ICON 1:31 (x=25, y=500, w=16, h=16)  ↳ ขอบซ้ายไม่ตรงกับ rows (24)
 *   SCREEN_B 0:2 360×640 (auto layout, itemSpacing 12, padding 8)
 *     └─ ITEM 2:11
 *   ตัวเล็กกว่า 200×200 ไม่นับเป็นหน้าจอ
 */
export const FX_DOC: SnapshotNode = {
  id: '0:0',
  name: 'Document',
  type: 'DOCUMENT',
  children: [
    {
      id: '0:1',
      name: 'Screen A',
      type: 'FRAME',
      absoluteBoundingBox: { x: 0, y: 0, width: 360, height: 640 },
      children: [
        { id: '1:11', name: 'Row1', type: 'RECTANGLE', absoluteBoundingBox: { x: 24, y: 80, width: 312, height: 100 } },
        { id: '1:12', name: 'Row2', type: 'RECTANGLE', absoluteBoundingBox: { x: 24, y: 196, width: 312, height: 100 } },
        { id: '1:13', name: 'Row3', type: 'RECTANGLE', absoluteBoundingBox: { x: 24, y: 312, width: 312, height: 100 } },
        { id: '1:14', name: 'LABEL', type: 'TEXT', characters: 'Hello', style: { fontSize: 16 }, absoluteBoundingBox: { x: 24, y: 40, width: 100, height: 20 } },
        {
          id: '1:3',
          name: 'Group',
          type: 'GROUP',
          children: [
            { id: '1:31', name: 'Icon', type: 'VECTOR', absoluteBoundingBox: { x: 25, y: 500, width: 16, height: 16 } },
          ],
        },
      ],
    },
    {
      id: '0:2',
      name: 'Screen B',
      type: 'FRAME',
      absoluteBoundingBox: { x: 400, y: 0, width: 360, height: 640 },
      layoutMode: 'VERTICAL',
      itemSpacing: 12,
      paddingLeft: 8,
      paddingRight: 8,
      paddingTop: 8,
      paddingBottom: 8,
      children: [
        { id: '2:11', name: 'Item', type: 'RECTANGLE', absoluteBoundingBox: { x: 408, y: 8, width: 344, height: 40 } },
      ],
    },
    // ไอเท็มเล็กนอกหน้าจอ — ไม่นับเป็นหน้าจอและไม่มี frameId
    { id: '9:1', name: 'Tiny', type: 'FRAME', absoluteBoundingBox: { x: 900, y: 0, width: 100, height: 100 } },
  ],
};

export function makeSnapshot(): FigmaSnapshot {
  return {
    fileKey: 'TESTKEY',
    fileName: 'fixture.json',
    rootNodeId: '0:0',
    document: FX_DOC,
    fetchedAt: '2026-01-01T00:00:00.000Z',
    origin: 'file',
  };
}

export function makeIndex() {
  return buildNodeIndex(makeSnapshot());
}

test('NodeIndex — นับหน้าจอตามเกณฑ์ 200×200 และเก็บเฉพาะตัวนอกสุด', () => {
  const index = makeIndex();
  assert.deepEqual(index.frames.sort(), ['0:1', '0:2']);
  assert.equal(index.nodes.get('2:11')!.frameId, '0:2');
});

test('NodeIndex — parents และ frameOf เชื่อมโยงถูกต้อง', () => {
  const index = makeIndex();
  assert.equal(index.parents.get('1:11'), '0:1');
  assert.equal(index.parents.get('1:31'), '1:3');
  assert.equal(index.frameOf.get('1:13'), '0:1');
  assert.equal(index.frameOf.get('1:31'), '0:1');
  // Tiny อยู่นอกหน้าจอใด ๆ → ไม่มี frameId
  assert.equal(index.nodes.get('9:1')!.frameId, undefined);
});

test('NodeIndex — ค่า properties ที่สกัดมาตรงกับข้อมูล Figma', () => {
  const index = makeIndex();
  const b = index.nodes.get('0:2')!;
  assert.equal(b.layoutMode, 'VERTICAL');
  assert.equal(b.itemSpacing, 12);
  assert.deepEqual(b.padding, { left: 8, right: 8, top: 8, bottom: 8 });
  const label = index.nodes.get('1:14')!;
  assert.equal(label.type, 'TEXT');
  assert.equal(label.characters, 'Hello');
  assert.equal(label.fontSizePx, 16);
});

test('nodePath — ไต่สาย parent จากบนสุดถึงตัวเอง ข้าม DOCUMENT', () => {
  const index = makeIndex();
  // path เริ่มจากหน้าจอ (top-level) ลงมาถึงตัวเอง
  assert.equal(nodePath(index, '1:31'), 'Screen A -> Group -> Icon');
  assert.equal(nodePath(index, '1:14'), 'Screen A -> LABEL');
  // top-level เอง → path คือชื่อตัวเองเดียว
  assert.equal(nodePath(index, '0:1'), 'Screen A');
  // descriptor รวม id + ชื่อ + path (top-level ไม่ซ้ำชื่อ)
  assert.equal(nodeDescriptor(index, '2:11'), '2:11 (Item, Screen B -> Item)');
  assert.equal(nodeDescriptor(index, '0:1'), '0:1 (Screen A)');
  assert.equal(nodeDescriptor(index, '1:31'), '1:31 (Icon, Screen A -> Group -> Icon)');
});

test('NodeIndex — duplicate id เก็บกวาดไว้รายงาน ไม่ซ้ำใน map', () => {
  const snapshot = makeSnapshot();
  // จำลอง id ซ้ำ: แทนกลุ่มลูกด้วย id ที่มีอยู่แล้ว
  snapshot.document.children![0].children![4].children![0].id = '1:11';
  const index = buildNodeIndex(snapshot);
  assert.ok(index.duplicates.includes('1:11'));
});
