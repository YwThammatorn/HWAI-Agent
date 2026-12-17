import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadLocalSnapshot } from '../src/main/adapter/snapshot-loader.ts';
import { listLocalSnapshotFiles } from '../src/main/adapter/local-snapshot.ts';

const tree = {
  name: 'T',
  document: { id: '0:1', name: 'P', type: 'CANVAS', children: [{ id: '2:13', name: 'F', type: 'FRAME', children: [] }] },
};

test('loadLocalSnapshot: เลือกไฟล์ตามชื่อ ใช้ root เมื่อไม่ระบุ node-id', () => {
  const dir = mkdtempSync(join(tmpdir(), 'snap-'));
  writeFileSync(join(dir, 'a.json'), JSON.stringify(tree));
  assert.deepEqual(listLocalSnapshotFiles(dir), ['a.json']);
  assert.equal(loadLocalSnapshot({ fileName: 'a.json', localDir: dir }).snapshot.rootNodeId, '0:1');
  assert.equal(loadLocalSnapshot({ fileName: 'a.json', nodeId: '2-13', localDir: dir }).snapshot.rootNodeId, '2:13');
});

test('loadLocalSnapshot: ปฏิเสธ path traversal และไฟล์ที่ไม่มี', () => {
  const dir = mkdtempSync(join(tmpdir(), 'snap-'));
  assert.throws(() => loadLocalSnapshot({ fileName: '../x.json', localDir: dir }));
  assert.throws(() => loadLocalSnapshot({ fileName: 'nope.json', localDir: dir }));
});
