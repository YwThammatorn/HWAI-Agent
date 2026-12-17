import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsvRubric } from '../src/main/web/rubric.ts';

test('parseCsvRubric — ไม่มีคอลัมน์ layer ก็ได้ (ทุกเกณฑ์เป็น agent)', () => {
  const csv = [
    'criterion_id,criterion_name,weight,max,cloIds,level_score,level_label,level_anchor',
    'C4,Layout,1,3,CLO1;CLO3,0,ไม่ผ่าน,x',
    'C4,Layout,1,3,CLO1;CLO3,3,ดีมาก,y',
  ].join('\n');
  const r = parseCsvRubric(csv);
  assert.equal(r.criteria.length, 1);
  assert.equal(r.criteria[0].layer, 'agent');
  assert.deepEqual(r.criteria[0].cloIds, ['CLO1', 'CLO3']);
  assert.equal(r.criteria[0].levels.length, 2);
});

test('parseCsvRubric — ช่อง anchor ที่ขึ้นบรรทัดใหม่ในเครื่องหมายคำพูดไม่ทำให้แถวขาด', () => {
  const csv =
    'criterion_id,criterion_name,weight,max,layer,cloIds,level_score,level_label,level_anchor\r\n' +
    'C4,Layout,1,3,agent,CLO1,0,ไม่ผ่าน,"บรรทัดแรก\nบรรทัดสอง, มีจุลภาค"\r\n' +
    'C4,Layout,1,3,agent,CLO1,3,ดี,y\r\n';
  const r = parseCsvRubric(csv);
  assert.equal(r.criteria[0].levels[0].anchor, 'บรรทัดแรก\nบรรทัดสอง, มีจุลภาค');
});

test('parseCsvRubric — แถวที่ขาดคอลัมน์จริงยังแจ้ง error ชัดเจน', () => {
  const csv = 'criterion_id,criterion_name,weight,max,cloIds,level_score,level_label,level_anchor\nC4,x';
  assert.throws(() => parseCsvRubric(csv), /แถวที่ 2 มีคอลัมน์ไม่ครบ/);
});

const HEAD = 'criterion_id,criterion_name,weight,max,layer,cloIds,level_score,level_label,level_anchor';

test('parseCsvRubric — layer = human / agent', () => {
  const csv = [HEAD, 'C1,A,0.5,3,human,CLO1,0,x,x', 'C2,B,0.5,3,agent,CLO1,0,x,x'].join('\n');
  const r = parseCsvRubric(csv);
  assert.equal(r.criteria[0].layer, 'human');
  assert.equal(r.criteria[1].layer, 'agent');
});

test('parseCsvRubric — layer = rule ถูกปฏิเสธพร้อมข้อความบอกว่ายกเลิกแล้ว', () => {
  const csv = [HEAD, 'C1,A,1,3,rule,CLO1,0,x,x'].join('\n');
  assert.throws(() => parseCsvRubric(csv), /ถูกยกเลิกแล้ว/);
  assert.throws(() => parseCsvRubric([HEAD, 'C1,A,1,3,foo,CLO1,0,x,x'].join('\n')), /agent" หรือ "human"/);
  assert.throws(() => parseCsvRubric([HEAD, 'C1,A,1,3,llm,CLO1,0,x,x'].join('\n')), /agent" หรือ "human"/);
});

test('parseCsvRubric — CSV เก่าที่ยังมี rule_kind/rule_param อ่านได้ (คอลัมน์ถูกข้าม)', () => {
  const csv = [
    'criterion_id,criterion_name,weight,max,layer,rule_kind,rule_param,cloIds,level_score,level_label,level_anchor',
    'C4,Layout,1,3,agent,,,CLO1,0,x,y',
  ].join('\n');
  const r = parseCsvRubric(csv);
  assert.equal(r.criteria[0].layer, 'agent');
  assert.equal('rule' in r.criteria[0], false);
});

test('parseCsvRubric — header CLO ชื่ออื่น (clo_ids, clos) ไม่รองรับแล้ว ต้องใช้ cloIds เท่านั้น', () => {
  const csv = 'criterion_id,criterion_name,weight,max,clo_ids,level_score,level_label,level_anchor\nC4,x,1,3,CLO1,0,a,b';
  assert.throws(() => parseCsvRubric(csv), /ขาดคอลัมน์ "cloIds"/);
});
