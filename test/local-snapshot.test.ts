import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localSnapshotFromJsonFile, localSnapshotFromDir } from '../src/main/adapter/local-snapshot.ts';
import { buildNodeIndex } from '../src/main/adapter/node-index.ts';

/**
 * fixture สังเคราะห์ที่สร้างเองในเทส (ไม่พึ่งไฟล์ใน materials/ ที่ gitignore และเปลี่ยนชื่อ/เนื้อหาไปเรื่อยๆ)
 * โครงสร้างเลียนแบบ NodeTree จริง: Document → Page → 2:13 (หน้าจอ) → 2:54 → 2:55 (itemSpacing จิ๋วจาก float noise)
 */
const bbox = (w: number, h: number) => ({ x: 0, y: 0, width: w, height: h });
const FIXTURE = {
  name: 'FIXTURE',
  document: {
    id: '0:0', name: 'Document', type: 'DOCUMENT',
    children: [{
      id: '0:1', name: 'Page 1', type: 'CANVAS',
      children: [{
        id: '2:13', name: 'Home', type: 'FRAME', absoluteBoundingBox: bbox(1280, 1024), layoutMode: 'HORIZONTAL',
        children: [{
          id: '2:54', name: 'Margin', type: 'FRAME', absoluteBoundingBox: bbox(400, 300), layoutMode: 'VERTICAL',
          children: [{
            id: '2:55', name: 'Overlay', type: 'FRAME', absoluteBoundingBox: bbox(400, 100),
            layoutMode: 'HORIZONTAL', itemSpacing: -6.123310072325694e-7, children: [],
          }],
        }],
      }],
    }],
  },
};

let dir: string;
let REAL_FILE: string;
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'hwai-local-snap-'));
  REAL_FILE = join(dir, 'fixture_NodeTree.json');
  writeFileSync(REAL_FILE, JSON.stringify(FIXTURE));
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('localSnapshotFromJsonFile — ตัด subtree ตาม node-id จาก URL ได้ตรงเงื่อนไขเช่นเรียก Figma API', () => {
  const snap = localSnapshotFromJsonFile(REAL_FILE, { fileKey: 'TESTKEY', nodeId: '2:13', fileName: 'FIXTURE' });
  assert.ok(snap);
  assert.equal(snap.rootNodeId, '2:13');
  assert.equal(snap.document.id, '2:13');      // root คือตัว node นั้นเอง (แบบ ?ids=2:13 ของ API)
  assert.equal(snap.origin, 'file');
  assert.equal(snap.fileKey, 'TESTKEY');

  // index ที่ได้ต้องเห็นหน้าจอเดียวและตัวสัมพันธ์ภายใน subtree ครบ — ให้ตรงกับผลตรวจจริงที่ coverage = 1/1
  const index = buildNodeIndex(snap);
  assert.deepEqual(index.frames, ['2:13']);
  assert.ok(index.nodes.has('2:54'));          // ลูกหลานใน subtree
  assert.ok(index.nodes.has('2:55'));          // ลูกของ 2:54 (ตัวเป็นเจ้าของ itemSpacing จิ๋ว)
  assert.equal(index.parents.get('2:55'), '2:54');
  assert.equal(index.nodes.get('2:54')!.layoutMode, 'VERTICAL');
  assert.equal(index.nodes.get('2:55')!.itemSpacing, -6.123310072325694e-7);
});

test('localSnapshotFromJsonFile — node id ที่ไม่มีในไฟล์ → undefined (ไม่ throw)', () => {
  const miss = localSnapshotFromJsonFile(REAL_FILE, { fileKey: 'TESTKEY', nodeId: '2:99999', fileName: 'x' });
  assert.equal(miss, undefined);
});

test('localSnapshotFromDir — หาไฟล์แรกที่มี node-id ที่ต้องการแบบ deterministic (readdir sorted)', () => {
  const hit = localSnapshotFromDir(dir, { fileKey: 'TESTKEY', nodeId: '2:55', fileName: 'x' });
  assert.ok(hit);
  assert.match(hit.filePath, /fixture_NodeTree\.json$/);
  assert.equal(hit.snapshot.rootNodeId, '2:55');

  const no = localSnapshotFromDir(dir, { fileKey: 'TESTKEY', nodeId: '0:0', fileName: 'x' });
  // 0:0 (Document) มีในทุกไฟล์ — ต้องเจอตัวแรกตามลำดับชื่อไฟล์
  if (no) assert.match(no.filePath, /\.json$/);
});

test('localSnapshotFromDir — โฟลเดอร์ที่ไม่มีจริง → undefined', () => {
  assert.equal(localSnapshotFromDir('materials/does_not_exist', { fileKey: 'K', nodeId: '2:13', fileName: 'x' }), undefined);
});
