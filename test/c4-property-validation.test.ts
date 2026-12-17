import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateC4Submit } from '../src/agent/C4/c4-layout-agent.ts';
import { buildNodeIndex, type FigmaSnapshot, type SnapshotNode, type NodeIndex } from '../src/main/adapter/node-index.ts';

/**
 * fixture จำลองเคสจริงจากไฟล์ HWAI_test_66010123 (node_id 2:54 / 2:55):
 *   - 2:54 = FRAME มี Auto Layout (VERTICAL) แต่ **ไม่มีฟิลด์ itemSpacing** เลย
 *   - 2:55 = ลูกของ 2:54 มี itemSpacing จิ๋ว -6.123310072325694e-7 (float noise ~0 ของ Figma)
 *   เคสจริง: โมเดลเคยอ้าง evidence "items_spacing = -6.12e-7 @ node 2:54" (ค่าของลูก → พ่อ)
 *   และรอด validate เพราะชื่อ property "items_spacing" ไม่ตรง branch ไหน → default ยอมรับ (บั๊กเดิม)
 */
const REAL_CASE_DOC: SnapshotNode = {
  id: '0:0',
  name: 'Document',
  type: 'DOCUMENT',
  children: [
    {
      id: '2:13',
      name: 'Home',
      type: 'FRAME',
      absoluteBoundingBox: { x: 2713, y: 100, width: 1280, height: 800 },
      layoutMode: 'VERTICAL',
      itemSpacing: 0,
      children: [
        // พ่อ — layoutMode VERTICAL แต่ไม่มี itemSpacing (ตาม raw JSON จริง)
        {
          id: '2:54',
          name: 'Container',
          type: 'FRAME',
          absoluteBoundingBox: { x: 3353, y: 210.71826171875, width: 611.0108032226562, height: 360.5634765625 },
          layoutMode: 'VERTICAL',
          children: [
            // ลูก — ตัวเป็นเจ้าของค่า -6.123e-7 จริง
            {
              id: '2:55',
              name: 'Background+Border+Shadow',
              type: 'FRAME',
              absoluteBoundingBox: { x: 3352.9999609085867, y: 210.71826171875, width: 614.0181623934327, height: 360.5634833129045 },
              layoutMode: 'VERTICAL',
              itemSpacing: -6.123310072325694e-7,
              children: [
                { id: '2:56', name: 'Text', type: 'TEXT', characters: 'x', absoluteBoundingBox: { x: 3355, y: 215, width: 600, height: 30 } },
              ],
            },
          ],
        },
      ],
    },
  ],
};

function realCaseSnapshot(): FigmaSnapshot {
  return {
    fileKey: 'TESTKEY',
    fileName: 'real-case.json',
    rootNodeId: '2:13',
    document: REAL_CASE_DOC,
    fetchedAt: '2026-01-01T00:00:00.000Z',
    origin: 'file',
  };
}

function realCaseIndex(): NodeIndex {
  return buildNodeIndex(realCaseSnapshot());
}

test('validate — ค่า itemSpacing ของ "ลูก" (2:55) ถูกอ้างเป็นของ "พ่อ" (2:54) ต้องถูกตัด', () => {
  const index = realCaseIndex();
  const verdict = validateC4Submit(
    {
      level: 2,
      reason: 'x',
      evidence: [
        // อ้างชื่อแบบที่โมเดลเคยเขียน (items_spacing) และค่าที่มีอยู่จริง แต่ผิด node เจ้าของ
        { node_ids: ['2:54'], property: 'items_spacing', observed_values: [-6.123310072325694e-7] },
      ],
    },
    index,
  );
  assert.equal(verdict.evidence.length, 0); // ตัดหมด
  assert.equal(verdict.needsHuman, true);
  assert.equal(verdict.evidence_rejected!.length, 1);
  const why = verdict.evidence_rejected![0].reason;
  // ต้องบอกเหตุผลชัดว่าค่าไม่พูดเข้ากับค่าที่ 2:54 มีจริง (ไม่ใช่ค่าของลูก)
  assert.match(why, /ไม่ตรงกับ snapshot|ไม่รู้จัก/);
  if (why.includes('ไม่ตรงกับ snapshot')) assert.match(why, /\(\s*ไม่มี\s*\)|ไม่มี/); // ตรวจซ้ำได้ชุดว่างจาก autolayout
});

test('validate — property ทุกสะกด (items_spacing / item spacing / ItemSpacing) ที่อ้างถูก node ต้องผ่าน', () => {
  const index = realCaseIndex();
  const aliases = ['items_spacing', 'item spacing', 'itemspacing', 'itemSpacing'];
  for (const property of aliases) {
    const verdict = validateC4Submit(
      {
        level: 2,
        reason: 'x',
        evidence: [{ node_ids: ['2:55'], property, observed_values: [-6.123310072325694e-7] }],
      },
      index,
    );
    assert.equal(verdict.needsHuman, false, `alias "${property}" ควรผ่าน`);
    assert.equal(verdict.evidence.length, 1, `alias "${property}" ควรเข้า evidence`);
  }
});

test('validate — การตั้งชื่อ property ที่ระบบไม่รู้จักต้องถูกตัด เพราะตรวจค่ากับ snapshot ไม่ได้', () => {
  const index = realCaseIndex();
  const verdict = validateC4Submit(
    {
      level: 2,
      reason: 'x',
      evidence: [{ node_ids: ['2:55'], property: 'colour_scheme', observed_values: [123] }],
    },
    index,
  );
  assert.equal(verdict.evidence.length, 0);
  assert.equal(verdict.evidence_rejected!.length, 1);
  assert.match(verdict.evidence_rejected![0].reason, /ไม่รู้จัก/);
});

test('validate — property "size" ต้องตรวจได้กับ bbox จริงของ node (ค่าจาก 2:54 ในรายงานจริง)', () => {
  const index = realCaseIndex();
  const ok = validateC4Submit(
    {
      level: 2,
      reason: 'ขนาดเป็นทศนิยมไม่สวย บ่งชี้ไม่ได้ snap กับ spatial system',
      evidence: [{ node_ids: ['2:54'], property: 'size', observed_values: ['611.0108032226562×360.5634765625'] }],
    },
    index,
  );
  assert.equal(ok.needsHuman, false);
  assert.equal(ok.evidence.length, 1);
  assert.equal(ok.evidence[0].property, 'size');

  const bogus = validateC4Submit(
    {
      level: 2,
      reason: 'x',
      evidence: [{ node_ids: ['2:54'], property: 'size', observed_values: ['999×999'] }],
    },
    index,
  );
  assert.equal(bogus.evidence.length, 0);
  assert.match(bogus.evidence_rejected![0].reason, /ไม่ตรงกับ snapshot/);
  assert.match(bogus.evidence_rejected![0].reason, /611\.0108032226562×360\.5634765625/);  // ต้องบอกค่า bbox จริงกลับไป
});

test('validate — acquisition padding (ชื่อประหลาดที่ปรากฏใน report จริง) ยังตรวจได้ผ่าน branch padding', () => {
  const index = realCaseIndex();
  const verdict = validateC4Submit(
    {
      level: 2,
      reason: 'x',
      evidence: [
        // ชื่อแบบที่โมเดลเคยเขียนจริง: "padding_left/right (bbox x=2713, content x=2745)"
        { node_ids: ['2:13'], property: 'padding_left/right (bbox x=2713, content x=2745)', observed_values: [32] },
      ],
    },
    index,
  );
  // 2:13 ไม่มี auto-layout padding และ distinct ขอบลูกไม่มี 32 → ต้องถูกตัดพร้อมเหตุผลเข้าใจได้
  // (รายงานจริงผ่านไปเพราะ live snapshot มีข้อมูล padding ที่ local ไม่มี — จุดนี้ทดสอบแค่ว่า branch ทำงานถึงแนวตัด)
  assert.equal(verdict.evidence_rejected!.length, 1); // อยู่ alignment/padding branch และค่า 32 ไม่ตรงกับฟิลด์จริงใน fixture → ตัด
});
