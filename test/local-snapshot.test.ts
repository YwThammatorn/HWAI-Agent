import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { localSnapshotFromJsonFile, localSnapshotFromDir, DEFAULT_LOCAL_TREE_DIR } from '../src/main/adapter/local-snapshot.ts';
import { buildNodeIndex, snapshotFromJsonFile } from '../src/main/adapter/node-index.ts';

/**
 * เทสเหล่านี้อิงโฟลเดอร์ materials/node_tree_responses/ (gitignore) โดยไม่ผูกชื่อไฟล์หรือเนื้อหาตายตัว
 * — เปลี่ยน/เพิ่มไฟล์ NodeTree ในโฟลเดอร์ได้อิสระ (1 หน้าจอ → หลายหน้าจอ → งานนักศึกษา)
 * เทสเลือกไฟล์ .json ล่าสุดจาก timestamp ท้ายชื่อไฟล์ (fallback mtime) แล้วหา node ที่ใช้ทดสอบจากเนื้อหาไฟล์นั้นเอง
 * ถ้าโฟลเดอร์ไม่มีไฟล์ (เช่นบน cloud) เทสจะถูกข้าม ไม่ตก
 */
const files = existsSync(DEFAULT_LOCAL_TREE_DIR)
  ? readdirSync(DEFAULT_LOCAL_TREE_DIR).filter((f) => f.endsWith('.json')).sort()
  : [];
const skip = files.length === 0 ? `ไม่มีไฟล์ .json ใน ${DEFAULT_LOCAL_TREE_DIR}` : false;
/**
 * เวลาจากท้ายชื่อไฟล์ `_dd-mm-yyyy_HH-MM.json` (ปี พ.ศ.) → ตัวเลขเทียบลำดับได้; ไม่มีรูปแบบนี้ → undefined
 * (ไม่ใช้ mtime เป็นหลัก เพราะบน Windows การก๊อปไฟล์ใน Explorer คง mtime เดิมไว้ ไฟล์เก่าที่ก๊อปมาใหม่จึงไม่ถูกมองว่าล่าสุด)
 */
function nameStamp(file: string): number | undefined {
  const m = /_(\d{2})-(\d{2})-(\d{4})_(\d{2})-(\d{2})\.json$/.exec(file);
  return m ? Number(m[3] + m[2] + m[1] + m[4] + m[5]) : undefined;
}
/** ล่าสุดก่อน: มี timestamp ในชื่อมาก่อนไม่มี → timestamp มากสุด → mtime → ชื่อ */
function newestFirst(a: string, b: string): number {
  const sa = nameStamp(a), sb = nameStamp(b);
  if (sa !== undefined && sb !== undefined && sa !== sb) return sb - sa;
  if ((sa === undefined) !== (sb === undefined)) return sa === undefined ? 1 : -1;
  const ma = statSync(join(DEFAULT_LOCAL_TREE_DIR, a)).mtimeMs, mb = statSync(join(DEFAULT_LOCAL_TREE_DIR, b)).mtimeMs;
  return mb - ma || a.localeCompare(b);
}
const FILE = files.length > 0 ? join(DEFAULT_LOCAL_TREE_DIR, [...files].sort(newestFirst)[0]) : '';

/** หา node ทดสอบจากไฟล์: หน้าจอแรก และลูกหลานที่ลึกที่สุดภายใต้หน้าจอนั้น */
function pickTargets() {
  const full = buildNodeIndex(snapshotFromJsonFile(FILE));
  const frameId = full.frames[0];
  assert.ok(frameId, 'ไฟล์ต้องมีอย่างน้อย 1 หน้าจอ');
  const depth = (id: string): number => {
    let d = 0;
    for (let p = full.parents.get(id); p; p = full.parents.get(p)) d++;
    return d;
  };
  const inFrame = [...full.nodes.values()].filter((n) => n.frameId === frameId && n.id !== frameId);
  const deep = inFrame.sort((a, b) => depth(b.id) - depth(a.id) || a.id.localeCompare(b.id))[0];
  return { full, frameId, deepId: deep?.id };
}

test('localSnapshotFromJsonFile — ตัด subtree ตาม node-id จาก URL ได้ตรงเงื่อนไขเช่นเรียก Figma API', { skip }, () => {
  const { full, frameId, deepId } = pickTargets();
  const snap = localSnapshotFromJsonFile(FILE, { fileKey: 'TESTKEY', nodeId: frameId, fileName: 'x' });
  assert.ok(snap);
  assert.equal(snap.rootNodeId, frameId);
  assert.equal(snap.document.id, frameId);      // root คือตัว node นั้นเอง (แบบ ?ids= ของ API)
  assert.equal(snap.origin, 'file');
  assert.equal(snap.fileKey, 'TESTKEY');

  // index ของ subtree ต้องเห็นหน้าจอเดียว และความสัมพันธ์/ค่าภายใน subtree ตรงกับ tree เต็ม
  const index = buildNodeIndex(snap);
  assert.deepEqual(index.frames, [frameId]);
  if (deepId) {
    assert.ok(index.nodes.has(deepId));
    assert.equal(index.parents.get(deepId), full.parents.get(deepId));
    assert.equal(index.nodes.get(deepId)!.itemSpacing, full.nodes.get(deepId)!.itemSpacing);
    assert.equal(index.nodes.get(deepId)!.layoutMode, full.nodes.get(deepId)!.layoutMode);
  }
});

test('localSnapshotFromJsonFile — node id ที่ไม่มีในไฟล์ → undefined (ไม่ throw)', { skip }, () => {
  const miss = localSnapshotFromJsonFile(FILE, { fileKey: 'TESTKEY', nodeId: '2:99999', fileName: 'x' });
  assert.equal(miss, undefined);
});

test('localSnapshotFromDir — หาไฟล์แรกที่มี node-id ที่ต้องการแบบ deterministic (readdir sorted)', { skip }, () => {
  const { deepId, frameId } = pickTargets();
  const target = deepId ?? frameId;
  const hit = localSnapshotFromDir(DEFAULT_LOCAL_TREE_DIR, { fileKey: 'TESTKEY', nodeId: target, fileName: 'x' });
  assert.ok(hit);
  assert.equal(hit.snapshot.rootNodeId, target);
  // ต้องได้ไฟล์แรกตามลำดับชื่อที่มี node นี้ (ไฟล์ก่อนหน้านั้นต้องไม่มี)
  const idx = files.findIndex((f) => hit.filePath.endsWith(f));
  assert.ok(idx >= 0);
  for (const earlier of files.slice(0, idx)) {
    assert.equal(localSnapshotFromJsonFile(join(DEFAULT_LOCAL_TREE_DIR, earlier), { fileKey: 'K', nodeId: target, fileName: 'x' }), undefined);
  }
});

test('localSnapshotFromDir — โฟลเดอร์ที่ไม่มีจริง → undefined', () => {
  assert.equal(localSnapshotFromDir('materials/does_not_exist', { fileKey: 'K', nodeId: '2:13', fileName: 'x' }), undefined);
});
