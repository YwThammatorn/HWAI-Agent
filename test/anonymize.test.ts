import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anonymizeSnapshot, assertClean } from '../src/main/anonymize.ts';
import { GuardedAgentLLM } from '../src/agent/C4/guarded-llm.ts';
import { MockAgentLLM } from '../src/agent/C4/mock-llm.ts';
import type { FigmaSnapshot } from '../src/main/adapter/node-index.ts';

const identity = {
  students: [{ id: '6501234', name: 'สมชาย ใจดี', email: 'somchai.j@uni.ac.th' }],
  groupName: 'Team Rocket',
};

function snapshotWithNames(): FigmaSnapshot {
  return {
    fileKey: 'K',
    fileName: 'Project of สมชาย ใจดี',
    rootNodeId: '0:0',
    fetchedAt: '2026-01-01T00:00:00.000Z',
    origin: 'file',
    document: {
      id: '0:0',
      name: 'Document',
      type: 'DOCUMENT',
      children: [
        {
          id: '0:1',
          name: 'Login by สมชาย',
          type: 'FRAME',
          children: [{ id: '1:1', name: 'T', type: 'TEXT', characters: 'รหัส 6501234 Team Rocket' }],
        },
      ],
    },
  };
}

test('anonymizeSnapshot — ถอดชื่อ/รหัส/ชื่อกลุ่มออกจากชื่อ node, ข้อความ และชื่อไฟล์', () => {
  const { snapshot, alias, forbidden } = anonymizeSnapshot(snapshotWithNames(), identity);
  const serialized = JSON.stringify(snapshot);
  assert.doesNotMatch(serialized, /สมชาย|ใจดี|6501234|Team Rocket|somchai/);
  assert.equal(snapshot.fileName, alias);
  assert.match(alias, /^S-[0-9a-f]{8}$/);
  assert.ok(forbidden.includes('6501234'));
  // โครงสร้างและ id ต้องคงเดิม เพื่อให้ evidence validation ยังอ้าง node ได้
  assert.equal(snapshot.document.children?.[0].id, '0:1');
});

test('anonymizeSnapshot — ไม่แก้ snapshot ต้นฉบับ และ alias สุ่มใหม่ทุกครั้ง', () => {
  const original = snapshotWithNames();
  const a = anonymizeSnapshot(original, identity);
  const b = anonymizeSnapshot(original, identity);
  assert.notEqual(a.alias, b.alias);
  assert.match(JSON.stringify(original), /6501234/);
});

test('assertClean — โยน error เมื่อข้อมูลระบุตัวตนหลุด', () => {
  assert.throws(() => assertClean('รหัส 6501234', ['6501234']), /หลุดออกมา/);
  assert.doesNotThrow(() => assertClean('ปลอดภัย', ['6501234']));
});

test('GuardedAgentLLM — บล็อก request ที่มีสตริงต้องห้ามก่อนถึง LLM จริง', async () => {
  let reached = false;
  const inner = {
    name: 'inner',
    chat: async () => {
      reached = true;
      return { content: 'ok', tool_calls: [] };
    },
  };
  const guarded = new GuardedAgentLLM(inner, ['6501234']);
  await assert.rejects(guarded.chat([{ role: 'user', content: 'id 6501234' }], []), /หลุดออกมา/);
  assert.equal(reached, false);
  await guarded.chat([{ role: 'user', content: 'clean' }], []);
  assert.equal(reached, true);
  assert.equal(new MockAgentLLM().name, 'mock-agent');
});
