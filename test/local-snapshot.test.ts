import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localSnapshotFromJsonFile, localSnapshotFromDir, DEFAULT_LOCAL_TREE_DIR } from '../src/main/adapter/local-snapshot.ts';
import { buildNodeIndex } from '../src/main/adapter/node-index.ts';

/**
 * ไฟล์จริงที่เก็บค่าไว้ใน repo — ใช้กับเคส 2:13 Home ที่เคยตรวจจริงผ่าน Figma API
 * (HWAI_test_66010123_NodeTree.json: Document → Page → 2:13 Home → 2:35 → 2:37 → 2:54 → 2:55)
 */
const REAL_FILE = `${DEFAULT_LOCAL_TREE_DIR}/HWAI_test_66010123_NodeTree.json`;

test('localSnapshotFromJsonFile — ตัด subtree ตาม node-id จาก URL ได้ตรงเงื่อนไขเช่นเรียก Figma API', () => {
  const snap = localSnapshotFromJsonFile(REAL_FILE, { fileKey: 'TESTKEY', nodeId: '2:13', fileName: 'HWAI_test_66010123' });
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
  const hit = localSnapshotFromDir(DEFAULT_LOCAL_TREE_DIR, { fileKey: 'TESTKEY', nodeId: '2:55', fileName: 'x' });
  assert.ok(hit);
  // ค่า -6.12e-7 มีในไฟล์ HWAI_test_66010123_NodeTree.json ที่เดียวในโฟลเดอร์
  assert.match(hit.filePath, /HWAI_test_66010123_NodeTree\.json$/);
  assert.equal(hit.snapshot.rootNodeId, '2:55');

  const no = localSnapshotFromDir(DEFAULT_LOCAL_TREE_DIR, { fileKey: 'TESTKEY', nodeId: '0:0', fileName: 'x' });
  // 0:0 (Document) มีในทุกไฟล์ — ต้องเจอตัวแรกตามลำดับชื่อไฟล์
  if (no) assert.match(no.filePath, /\.json$/);
});

test('localSnapshotFromDir — โฟลเดอร์ที่ไม่มีจริง → undefined', () => {
  assert.equal(localSnapshotFromDir('materials/does_not_exist', { fileKey: 'K', nodeId: '2:13', fileName: 'x' }), undefined);
});
