import assert from 'node:assert/strict';
import {test} from 'node:test';
import {accepted, cutFor, finishWork, fit, fitVisit, harness, measurements, registerCalendar, start} from './harness.js';

test('一件已缝、另一件未裁时，已完成初缝的衣件仍可试身并留旧凭据', async t => {
  const h = await harness();
  t.after(h.cleanup);
  const offer = await accepted(h, 2, 2);
  await registerCalendar(h);
  await h.command('cut1', 'cut', cutFor(offer, 1));
  await finishWork(h, 'assembly-1');
  const plan = await h.query('cut1', 'orders/o1/production');
  assert.equal(plan.state, 'cutting');
  assert.deepEqual(plan.awaitingCut, [2]);

  await fitVisit(h, 'v-old', start + 1200);
  const old = await h.command('fit1', 'fitting', fit('f-old', 'v-old', 1));
  assert.equal(old.fitting.outcome, 'pass');
  assert.equal(old.fitting.round, 1);
  await h.command('fit1', 'visit-close', {id: 'v-old', revision: 2, outcome: 'finished', reason: '旧尺寸首试通过'});

  const history = await h.query('fit1', 'measurements/c1');
  assert.equal(history.length, 1);
});

test('局部更正登记须引用新量体；差价与工期经另一经理确认后才计入顾客价款', async t => {
  const h = await harness();
  t.after(h.cleanup);
  const offer = await accepted(h, 2, 2);
  await registerCalendar(h);
  await h.command('cut1', 'cut', cutFor(offer, 1));
  await finishWork(h, 'assembly-1');
  await fitVisit(h, 'v-old', start + 1200);
  await h.command('fit1', 'fitting', fit('f-old', 'v-old', 1));
  await h.command('fit1', 'visit-close', {id: 'v-old', revision: 2, outcome: 'finished', reason: '旧试身'});

  await h.command('fit1', 'measure', {
    ...measurements('m2'), previous: 'm1',
    dimensions: {chest: 90, waist: 80, length: 65, arm: 53},
    posture: '抬臂补量：袖长53cm，原直立51cm'
  });

  // 默认袖片：allowance=20、increment=20、baseLength=580；arm 510→530 时用布 820→840，差 +20。
  const opened = await h.command('fit1', 'correction-open', {
    id: 'corr1', order: 'o1', profile: 'm2',
    detail: '抬臂袖长 +20mm，g1 裁片余量 20mm 足够，走修整',
    priceDelta: 25, newDeadline: start + 6 * 86400,
    items: [{garment: 1, parts: ['sleeve'], disposition: 'alter', reserve: 20,
      note: '实物复核放缝/折边余量 20mm'}]
  });
  assert.equal(opened.correction.status, 'registered');
  assert.equal(opened.correction.items[0].requiredDelta, 20);
  assert.equal(opened.correction.items[0].allowanceSufficient, true);
  assert.equal(opened.correction.items[0].materialSufficient, true);
  assert.deepEqual(opened.correction.items[0].refitParts, ['sleeve']);

  // 未确认前：顾客看到的仍是原约定价，拟认差价只作提议。
  let summary = await h.query('desk1', 'orders/o1/summary');
  assert.equal(summary.price.correctionDelta, 0);
  assert.equal(summary.price.proposedCorrectionDelta, 25);
  assert.equal(summary.price.amendedTotal, summary.price.quoted);

  // 试身岗位不能确认商业条款；受理人也不能自己确认自己登记的更正。
  await h.command('fit1', 'correction-approve',
    {id: 'corr1', statement: '顾客认可'}, 'role');
  await h.command('manager1', 'correction-open', {
    id: 'corr-self', order: 'o1', profile: 'm2', detail: '经理自登的更正',
    priceDelta: 0,
    items: [{garment: 2, parts: ['sleeve'], disposition: 'replan', reserve: 0}]
  });
  await h.command('manager1', 'correction-approve',
    {id: 'corr-self', statement: '经理自行确认'}, 'correction-independence');
  const approved = await h.command('manager1', 'correction-approve', {
    id: 'corr1', statement: '顾客现场确认：同意袖长修整，认可差价25分与新工期'
  });
  assert.equal(approved.correction.status, 'approved');
  assert.equal(approved.correction.priceDelta, 25);
  assert.equal(approved.correction.newDeadline, start + 6 * 86400);
  assert.equal(approved.correction.approval.by, 'manager1');

  summary = await h.query('desk1', 'orders/o1/summary');
  assert.equal(summary.price.correctionDelta, 25);
  assert.equal(summary.price.amendedTotal, summary.price.quoted + 25);
  assert.equal(summary.price.amendedDue, summary.price.quoted + 25 - summary.price.paid);

  const desk = await h.query('desk1', 'orders/o1/corrections');
  assert.equal(desk.corrections.length, 2);
  assert.equal(desk.corrections.find((c: any) => c.id === 'corr1').status, 'approved');
  assert.equal(desk.approvedDelta, 25);
});

test('余量不足的修整登记被拒绝；未裁衣件可按新尺寸登记改版并核对同色料', async t => {
  const h = await harness();
  t.after(h.cleanup);
  const offer = await accepted(h, 2, 2);
  await h.command('cut1', 'cut', cutFor(offer, 1));
  await finishWork(h, 'assembly-1');
  h.advance(start + 2000);
  await h.command('fit1', 'measure', {
    ...measurements('m2'), previous: 'm1',
    dimensions: {chest: 90, waist: 80, length: 65, arm: 58},
    posture: '抬臂补量：袖长58cm'
  });
  // arm 580 → 用布 820→? growth=ceil(280/20)=14 → 580+20+280... 以模块计算为准，差值 60。
  await h.command('fit1', 'correction-open', {
    id: 'corr-bad', order: 'o1', profile: 'm2', detail: '余量不足仍申请修整',
    priceDelta: 0,
    items: [{garment: 1, parts: ['sleeve'], disposition: 'alter', reserve: 20}]
  }, 'allowance-insufficient');

  const replan = await h.command('fit1', 'correction-open', {
    id: 'corr-g2', order: 'o1', profile: 'm2', detail: 'g2 未裁，按新袖长改版，同色 silk/green 充足',
    priceDelta: 0,
    items: [{garment: 2, parts: ['sleeve'], disposition: 'replan', reserve: 0}]
  });
  assert.equal(replan.correction.items[0].disposition, 'replan');
  assert.equal(replan.correction.items[0].materialSufficient, true);
  assert.ok(replan.correction.items[0].material[0].options.length >= 1);
});
