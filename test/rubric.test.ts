import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsvRubric } from '../src/main/web/rubric.ts';

test('parseCsvRubric — ไม่มีคอลัมน์ layer/rule_kind/rule_param ก็ได้ (ทุกเกณฑ์เป็น llm)', () => {
  const csv = [
    'criterion_id,criterion_name,weight,max,cloIds,level_score,level_label,level_anchor',
    'C4,Layout,1,3,CLO1;CLO3,0,ไม่ผ่าน,x',
    'C4,Layout,1,3,CLO1;CLO3,3,ดีมาก,y',
  ].join('\n');
  const r = parseCsvRubric(csv);
  assert.equal(r.criteria.length, 1);
  assert.equal(r.criteria[0].layer, 'llm');
  assert.deepEqual(r.criteria[0].cloIds, ['CLO1', 'CLO3']);
  assert.equal(r.criteria[0].levels.length, 2);
});

test('parseCsvRubric — ช่อง anchor ที่ขึ้นบรรทัดใหม่ในเครื่องหมายคำพูดไม่ทำให้แถวขาด', () => {
  const csv =
    'criterion_id,criterion_name,weight,max,layer,rule_kind,rule_param,cloIds,level_score,level_label,level_anchor\r\n' +
    'C4,Layout,1,3,llm,,,CLO1,0,ไม่ผ่าน,"บรรทัดแรก\nบรรทัดสอง, มีจุลภาค"\r\n' +
    'C4,Layout,1,3,llm,,,CLO1,3,ดี,y\r\n';
  const r = parseCsvRubric(csv);
  assert.equal(r.criteria[0].levels[0].anchor, 'บรรทัดแรก\nบรรทัดสอง, มีจุลภาค');
});

test('parseCsvRubric — แถวที่ขาดคอลัมน์จริงยังแจ้ง error ชัดเจน', () => {
  const csv = 'criterion_id,criterion_name,weight,max,cloIds,level_score,level_label,level_anchor\nC4,x';
  assert.throws(() => parseCsvRubric(csv), /แถวที่ 2 มีคอลัมน์ไม่ครบ/);
});
