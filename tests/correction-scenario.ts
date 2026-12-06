/**
 * pq-20261205-001-001 局部更正情景驱动。
 *
 * 同一订单两件外套：q1 按 m1 原尺寸报价并确认；外套1已落剪、完成初缝且在真实到店的
 * 旧试身中通过；外套2仍在布卷上。顾客补量 m2（抬臂袖长）后，受理局部更正：
 *   - repairable 情形：外套1现有余量够用 → 修整票 + 全新到店验证；外套2未裁按新尺寸改版，
 *     同色材料与原约定价逐项核对，差价/新工期经经理记录顾客认可后生效。
 *   - nonrepairable 情形：补量差值超过外套1裁片余量 → 修整登记被服务端拒绝，明确走重裁，
 *     并核对差价、新工期与所有不可绕过的凭据/范围边界。
 *
 * 运行：npm run correction （或 npm run build && node dist/tests/correction-scenario.js）
 */
import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {harness, cutFor} from './harness.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const REPORT_PATH = resolve(REPO, 'scenario/out/correction-report.json');
const bj = (y: number, mo: number, d: number, h: number, mi = 0) =>
  Math.floor(Date.UTC(y, mo - 1, d, h - 8, mi) / 1000);
const fen = (v: number) => (v / 100).toFixed(2) + ' 元';

const PATTERN_API = {
  id: 'coat-a', family: 'coat', revision: 1, currency: 'CNY',
  labour: 180000, depositBps: 3000, fittings: 2,
  preparationMinutes: 20, collectionMinutes: 15, buildMinutes: 180, maxGarments: 5,
  parts: [
    {code: 'body', kind: 'body', axis: 'chest', minimum: 700, maximum: 1400, allowance: 40,
      increment: 20, baseLength: 980, clothClass: 'wool', shadeGroup: 'shell'},
    {code: 'sleeve', kind: 'sleeves', axis: 'arm', minimum: 350, maximum: 1300, allowance: 30,
      increment: 20, baseLength: 620, clothClass: 'wool', shadeGroup: 'shell'},
    {code: 'lining', kind: 'lining', axis: 'length', minimum: 600, maximum: 1300, allowance: 20,
      increment: 20, baseLength: 900, clothClass: 'lining', shadeGroup: null}
  ]
};
const ROLLS = [
  {id: 'rf1', location: 'bund', clothClass: 'wool', shade: 'forest', length: 24000, unitPrice: 1280},
  {id: 'rf2', location: 'bund', clothClass: 'wool', shade: 'forest', length: 8000, unitPrice: 1560},
  {id: 'rn1', location: 'bund', clothClass: 'wool', shade: 'navy', length: 20000, unitPrice: 2000},
  {id: 'rl1', location: 'bund', clothClass: 'lining', shade: 'ivory', length: 16000, unitPrice: 420}
];
const M1 = {chest: 98, waist: 86, length: 74, arm: 52}; // cm，直立袖长 520mm
const m2Body = (armCm: number, posture: string) => ({
  id: 'm2', customer: 'c-lin', units: 'cm' as const, previous: 'm1',
  dimensions: {chest: 98, waist: 86, length: 74, arm: armCm}, posture
});

function sleeveNeed(armMm: number) {
  const p = PATTERN_API.parts[1];
  const growth = Math.ceil((armMm - p.minimum) / p.increment);
  return p.baseLength + p.allowance + growth * p.increment;
}

async function seedWorld() {
  const h = await harness();
  const steps: any[] = [];
  const cmd = async (actor: string, action: string, body: unknown, expect?: string) => {
    const at = h.now;
    const r: any = await h.command(actor, action, body as any, expect as any);
    steps.push({at, actor, action, ...(expect ? {expectedError: expect, code: r?.error} : {revision: r?.revision ?? null})});
    return r;
  };
  const q = async (actor: string, path: string) => h.query(actor, path);
  const goto = (ts: number) => h.advance(ts);

  // ---- 基础档案与原报价（2026-12-04）----
  goto(bj(2026, 12, 4, 9, 5));
  await cmd('manager1', 'pattern-add', PATTERN_API);
  goto(bj(2026, 12, 4, 9, 10));
  for (const roll of ROLLS) await cmd('stock1', 'roll-add', roll);
  goto(bj(2026, 12, 4, 9, 20));
  await cmd('desk1', 'order-open', {id: 'o1', customer: 'c-lin', channel: 'counter', location: 'bund'});
  goto(bj(2026, 12, 4, 9, 30));
  await cmd('fit1', 'measure', {
    id: 'm1', customer: 'c-lin', units: 'cm', dimensions: M1,
    posture: '初次量体：直立贴臂量袖长52cm；只记录站直姿态，未做抬臂动作记录'
  });
  goto(bj(2026, 12, 4, 9, 40));
  const T_Q_EXPIRES = bj(2026, 12, 11, 9, 40);
  const T_DEADLINE = bj(2026, 12, 18, 18, 0);
  const offer = await cmd('desk1', 'quote-offer', {
    id: 'q1', order: 'o1', profile: 'm1', pattern: 'coat-a', quantity: 2,
    expires: T_Q_EXPIRES, deadline: T_DEADLINE
  });
  const q1 = offer.quote;

  // ---- 试身间与班次 ----
  goto(bj(2026, 12, 4, 9, 50));
  await cmd('manager1', 'room-add', {
    id: 'r1', location: 'bund', supported: ['measure', 'fitting', 'collection'],
    opens: bj(2026, 12, 4, 8, 0), closes: bj(2026, 12, 12, 20, 0),
    minMinutes: 10, maxMinutes: 120, accessible: true
  });
  await cmd('manager1', 'room-add', {
    id: 'r2', location: 'bund', supported: ['measure', 'fitting'],
    opens: bj(2026, 12, 4, 8, 0), closes: bj(2026, 12, 12, 20, 0),
    minMinutes: 10, maxMinutes: 120, accessible: false
  });
  for (const person of ['fit1', 'fit2']) {
    for (const day of [4, 5, 6, 7, 8]) {
      const starts = bj(2026, 12, day, 9, 0);
      await cmd('manager1', 'shift-add', {
        id: `s-${person}-d${day}`, person, location: 'bund',
        starts, ends: starts + 86400, can: ['measure', 'fitting']
      });
    }
  }
  const deskShiftStart = bj(2026, 12, 4, 9, 0);
  await cmd('manager1', 'shift-add', {
    id: 's-desk1-d4', person: 'desk1', location: 'bund',
    starts: deskShiftStart, ends: deskShiftStart + 86400, can: ['collection']
  });

  // ---- 确认报价、收定金 ----
  goto(bj(2026, 12, 4, 10, 0));
  await cmd('desk1', 'quote-accept', {order: 'o1', quote: 'q1'});
  goto(bj(2026, 12, 4, 10, 5));
  await cmd('cash1', 'payment', {
    id: 'pay-dep', order: 'o1', amount: q1.deposit, method: 'card',
    externalRef: 'card-dep-20261204-01'
  });

  // ---- 外套1落剪 + 初缝完成；外套2不剪，留在卷上 ----
  goto(bj(2026, 12, 4, 14, 0));
  const cut1Result = await cmd('cut1', 'cut', cutFor(offer, 1));
  assert.equal(cut1Result.state, 'cutting');
  assert.equal(cut1Result.cut.length, 3);
  goto(bj(2026, 12, 4, 14, 10));
  await cmd('cut1', 'ticket-start', {ticket: 'assembly-1'});
  goto(bj(2026, 12, 4, 16, 30));
  await cmd('cut1', 'ticket-done', {ticket: 'assembly-1', note: '外套1衣身/袖片/里布初缝完成，按 q1 冻结裁片核对'});

  // ---- 旧到店试身：真实预约→到店→按 m1 通过→办结（凭据保留）----
  const T_OLD_BOOK = bj(2026, 12, 5, 9, 40);
  const T_OLD_START = bj(2026, 12, 5, 10, 0);
  const T_OLD_FIT = bj(2026, 12, 5, 10, 20);
  const T_OLD_CLOSE = bj(2026, 12, 5, 10, 40);
  goto(T_OLD_BOOK);
  await cmd('desk1', 'visit-book', {
    id: 'v-old', order: 'o1', type: 'fitting', bay: 'r1', person: 'fit1',
    starts: T_OLD_START, ends: T_OLD_START + 2700, accessible: false
  });
  goto(T_OLD_START);
  const arrivedOld = await cmd('desk1', 'visit-arrive', {id: 'v-old', revision: 1});
  assert.equal(arrivedOld.state, 'checked-in');
  goto(T_OLD_FIT);
  const fOld = await cmd('fit1', 'fitting', {
    id: 'f-old', order: 'o1', slot: 'v-old', garment: 1, profile: 'm1',
    outcome: 'pass', adjustments: []
  });
  assert.equal(fOld.fitting.round, 1);
  assert.equal(fOld.fitting.outcome, 'pass');
  goto(T_OLD_CLOSE);
  await cmd('fit1', 'visit-close', {
    id: 'v-old', revision: 2, outcome: 'finished',
    reason: '首次试穿：直立尺寸下外套1通过；袖长依据 m1 站直记录52cm'
  });

  // ---- 同店另一张完全不受更正影响的订单 o-keep：其预约与工票是“确认过程不得撤销”的范围见证 ----
  const T_G2_START = bj(2026, 12, 8, 10, 0);
  const T_KEEP = bj(2026, 12, 5, 11, 30);
  goto(T_KEEP);
  await cmd('desk1', 'order-open', {id: 'o-keep', customer: 'c-keep', channel: 'counter', location: 'bund'});
  await cmd('fit2', 'measure', {
    id: 'm-keep', customer: 'c-keep', units: 'cm',
    dimensions: {chest: 92, waist: 78, length: 70, arm: 50},
    posture: '另一顾客常规量体'
  });
  const keepOffer = await cmd('desk1', 'quote-offer', {
    id: 'q-keep', order: 'o-keep', profile: 'm-keep', pattern: 'coat-a', quantity: 1,
    expires: bj(2026, 12, 12, 11, 30), deadline: bj(2026, 12, 18, 18, 0)
  });
  await cmd('desk1', 'quote-accept', {order: 'o-keep', quote: 'q-keep'});
  await cmd('cash1', 'payment', {
    id: 'pay-keep', order: 'o-keep', amount: keepOffer.quote.deposit,
    method: 'cash', externalRef: 'cash-keep-01'
  });
  await cmd('cut2', 'cut', {
    order: 'o-keep', garment: 1, ticket: 'assembly-keep', assigned: 'cut2',
    checkedPieces: keepOffer.pieces.map((p: any) => p.id)
  });
  await cmd('cut2', 'ticket-start', {ticket: 'assembly-keep'});
  await cmd('cut2', 'ticket-done', {ticket: 'assembly-keep', note: 'o-keep 外套初缝完成，与 o1 局部更正无关'});
  const T_KEEP_VISIT = bj(2026, 12, 7, 10, 0);
  await cmd('desk1', 'visit-book', {
    id: 'v-keep', order: 'o-keep', type: 'fitting', bay: 'r1', person: 'fit2',
    starts: T_KEEP_VISIT, ends: T_KEEP_VISIT + 2700, accessible: false
  });

  return {h, cmd, q, goto, steps, offer, q1, oldFitting: fOld.fitting, T_DEADLINE,
    keep: {order: 'o-keep', offer: keepOffer, ticket: 'assembly-keep', visit: 'v-keep'},
    times: {
    T_G2_START,
    T_RETURN: bj(2026, 12, 6, 9, 30), T_M2: bj(2026, 12, 6, 9, 40),
    T_CHECK: bj(2026, 12, 6, 10, 0), T_IV: bj(2026, 12, 6, 10, 10),
    T_PROBE: bj(2026, 12, 6, 10, 20), T_CORR: bj(2026, 12, 6, 10, 40),
    T_APPROVE: bj(2026, 12, 6, 11, 10), T_CLOSE_IV: bj(2026, 12, 6, 11, 20),
    T_REUSE: bj(2026, 12, 6, 11, 30), T_FINAL: bj(2026, 12, 6, 17, 20)
  }};
}

async function commonHoldsAndProbes(w: Awaited<ReturnType<typeof seedWorld>>, armCm: number) {
  const {h, cmd, q, goto, times} = w;
  goto(times.T_RETURN);
  goto(times.T_M2);
  const m2 = await cmd('fit1', 'measure', m2Body(armCm,
    armCm === 54
      ? '12月6日补量：抬臂约45度自然保持，袖长54cm；m1 为直立贴臂52cm，抬臂需多留量'
      : '12月6日补量：抬臂时袖长58cm；原 m1 直立52cm，差值超出已裁袖片余量'));
  assert.equal(m2.dimensions.arm, armCm * 10);

  // 量体版本链必须从最新版本更正；从 m1 再开分支被拒。
  await cmd('fit1', 'measure', {
    id: 'm3-stale', customer: 'c-lin', units: 'cm', previous: 'm1',
    dimensions: {chest: 98, waist: 86, length: 74, arm: 55}
  }, 'measurement-stale');

  goto(times.T_CHECK);
  const stock = await q('stock1', 'stock/bund');
  const forestLots = await q('stock1', 'cloth-lots/bund?shade=forest');
  const cloth = await q('cut1', 'orders/o1/cloth');
  const quotes = await q('desk1', 'orders/o1/quotes');
  const summaryBefore = await q('desk1', 'orders/o1/summary');
  const profiles = await q('fit1', 'measurements/c-lin');
  assert.equal(quotes.length, 1);
  assert.equal(quotes[0].state, 'accepted');
  assert.equal(quotes[0].profile, 'm1');
  assert.equal(profiles.length, 2);
  assert.deepEqual(profiles.filter((p: any) => p.latest).map((p: any) => p.id), ['m2']);
  assert.equal(profiles.find((p: any) => p.id === 'm1').dimensions.arm, 520);

  goto(times.T_IV);
  await cmd('fit1', 'intervention-open', {
    id: 'iv-g1', order: 'o1', garment: 1, category: 'size-dispute',
    detail: `补量 m2 抬臂袖长${armCm}cm 对比 m1 直立52cm；外套1已落剪初缝且 f-old 按旧尺寸通过，冻结该件试身/质验/交付`
  });
  await cmd('fit1', 'intervention-open', {
    id: 'iv-g2', order: 'o1', garment: 2, category: 'size-dispute',
    detail: '外套2未裁剪仍在 rf1 布卷；暂停按 q1 旧袖段落剪，待同色料核对与顾客确认新尺寸/差价/工期'
  });

  goto(times.T_PROBE);
  // 冻结期内按旧依据剪外套2被挡。
  await cmd('cut1', 'cut', cutFor(w.offer, 2), 'intervention');
  // 已进制作的订单不能另立报价——不能把订单直接改成新尺寸。
  await cmd('desk1', 'quote-offer', {
    id: 'q2-rewrite', order: 'o1', profile: 'm2', pattern: 'coat-a', quantity: 2,
    expires: bj(2026, 12, 12, 9, 40), deadline: bj(2026, 12, 19, 18, 0)
  }, 'order-state');
  // 不能用整单取消来“确认更正”。
  await cmd('desk1', 'order-cancel', {order: 'o1', reason: '借更正整单撤销'}, 'cancellation');
  // 旧到店凭据已经办结，不能重新到店。
  await cmd('desk1', 'visit-arrive', {id: 'v-old', revision: 3}, 'appointment-stale');

  return {stock, forestLots, cloth, quotes, summaryBefore, profiles};
}

function pieceCost(p: any, len: number) {
  return Math.ceil(len * p.unitPrice / 1000);
}

async function runRepairable() {
  const w = await seedWorld();
  const {h, cmd, q, goto, times, offer, q1, oldFitting, T_DEADLINE} = w;
  const checks = await commonHoldsAndProbes(w, 54);
  const sleeveOld = sleeveNeed(520);
  const sleeveNew = sleeveNeed(540);
  assert.equal(sleeveOld, 830);
  assert.equal(sleeveNew, 850);
  const g2SleevePiece = offer.pieces.find((p: any) => p.garment === 2 && p.part === 'sleeve');
  const rf1 = checks.stock.find((r: any) => r.id === 'rf1');
  const rf2 = checks.stock.find((r: any) => r.id === 'rf2');
  const deltaG2Cost = pieceCost(g2SleevePiece, sleeveNew) - pieceCost(g2SleevePiece, sleeveOld);
  assert.equal(deltaG2Cost, 25);

  goto(times.T_CORR);
  const corr = await cmd('fit1', 'correction-open', {
    id: 'corr-main', order: 'o1', profile: 'm2',
    detail: '受理一次有 m2 实测量体记录的局部更正：仅袖长相关部件。外套1余量判定可修整；外套2未裁按新尺寸改版。同色 forest 料与 q1 原约定价已核对。',
    priceDelta: deltaG2Cost, newDeadline: bj(2026, 12, 19, 18, 0),
    items: [
      {garment: 1, parts: ['sleeve'], disposition: 'alter', reserve: PATTERN_API.parts[1].allowance,
        intervention: 'iv-g1',
        note: `实物复核袖片可放余量 ${PATTERN_API.parts[1].allowance}mm ≥ 所需 ${sleeveNew - sleeveOld}mm`},
      {garment: 2, parts: ['sleeve'], disposition: 'replan', reserve: 0, intervention: 'iv-g2',
        note: `未裁剪；rf1(${rf1.shade}) 当前最大可用连续段 ${rf1.largest}mm、rf2 ${rf2.largest}mm，新袖长 ${sleeveNew}mm 可满足`}
    ]
  });
  const correction = corr.correction;
  assert.equal(correction.status, 'registered');
  assert.equal(correction.items[0].disposition, 'alter');
  assert.equal(correction.items[0].requiredDelta, 20);
  assert.equal(correction.items[0].allowanceSufficient, true);
  assert.deepEqual(correction.items[0].refitParts, ['sleeve']);
  assert.equal(correction.items[1].disposition, 'replan');
  assert.equal(correction.items[1].requiredDelta, 20);
  assert.equal(correction.items[1].materialSufficient, true);

  const proposedSummary = await q('desk1', 'orders/o1/summary');
  assert.equal(proposedSummary.price.proposedCorrectionDelta, 25);
  assert.equal(proposedSummary.price.correctionDelta, 0);
  assert.equal(proposedSummary.price.amendedTotal, q1.total);

  goto(times.T_APPROVE);
  const approved = await cmd('manager1', 'correction-approve', {
    id: 'corr-main',
    statement: '顾客 c-lin 2026-12-06 11:10 现场认可：外套1袖长按抬臂尺寸修整且不加价；外套2按新袖长850mm制作，认可同色补料差价25分；认可新工期 2026-12-19 18:00（原约定送达 12-18 18:00）。'
  });
  assert.equal(approved.correction.status, 'approved');
  assert.equal(approved.correction.priceDelta, 25);

  const approvedSummary = await q('desk1', 'orders/o1/summary');
  assert.equal(approvedSummary.price.correctionDelta, 25);
  assert.equal(approvedSummary.price.amendedTotal, q1.total + 25);

  goto(times.T_CLOSE_IV);
  await cmd('manager1', 'intervention-close', {
    id: 'iv-g1',
    resolution: 'corr-main 已经顾客认可：g1 袖片余量30mm够用，按+20mm修整；解除该件 fitting/quality/release/cut 冻结，办理更正试身与修整票'
  });
  await cmd('manager1', 'intervention-close', {
    id: 'iv-g2',
    resolution: 'corr-main 已经顾客认可：g2 未裁，forest 同色材料核对充足，按 m2 新袖长850mm落剪；解除该件 cut 冻结'
  });

  goto(times.T_REUSE);
  // 旧到店凭据 v-old 已办结且承载 f-old，不能替代更正后的新验证。
  await cmd('fit1', 'fitting', {
    id: 'f-reuse-old', order: 'o1', slot: 'v-old', garment: 1, profile: 'm2',
    outcome: 'pass', adjustments: []
  }, 'fitting-visit');

  // ---- 外套1：新预约 v-dx 实际到店 → 更正诊断试身（adjust）→ 修整票 adj-1 ----
  const T_DX_BOOK = bj(2026, 12, 6, 13, 20);
  const T_DX_START = bj(2026, 12, 6, 13, 30);
  const T_DX_FIT = bj(2026, 12, 6, 13, 50);
  const T_DX_CLOSE = bj(2026, 12, 6, 14, 10);
  goto(T_DX_BOOK);
  await cmd('desk1', 'visit-book', {
    id: 'v-dx', order: 'o1', type: 'fitting', bay: 'r1', person: 'fit1',
    starts: T_DX_START, ends: T_DX_START + 2700, accessible: false
  });
  goto(T_DX_START);
  await cmd('desk1', 'visit-arrive', {id: 'v-dx', revision: 1});
  goto(T_DX_FIT);
  const fDx = await cmd('fit1', 'fitting', {
    id: 'f-dx', order: 'o1', slot: 'v-dx', garment: 1, profile: 'm2',
    outcome: 'adjust',
    adjustments: [{part: 'sleeve', delta: 20, comment: '抬臂补量+20mm；放袖缝余量20mm达到新袖长850mm'}],
    ticket: 'adj-1', assigned: 'cut1'
  });
  assert.equal(fDx.fitting.round, 2);
  assert.equal(fDx.ticket.phase, 'adjustment');
  assert.equal(fDx.ticket.previous, 'assembly-1');
  assert.deepEqual(fDx.ticket.changes, ['sleeve']);
  goto(T_DX_CLOSE);
  await cmd('fit1', 'visit-close', {
    id: 'v-dx', revision: 2, outcome: 'finished', reason: '更正诊断试身完成，开修整票 adj-1（仅 sleeve）'
  });

  // ---- 修整施工 ----
  goto(bj(2026, 12, 6, 15, 0));
  await cmd('cut1', 'ticket-start', {ticket: 'adj-1'});
  goto(bj(2026, 12, 6, 15, 40));
  await cmd('cut1', 'ticket-done', {
    ticket: 'adj-1', note: '按 m2 放出袖长20mm，缝份/折边复位，实物复核袖长达到850mm'
  });

  // ---- 新验证预约 v-ok（另一位试身师 fit2）→ 到店 → 按 m2 通过 ----
  const T_OK_BOOK = bj(2026, 12, 6, 16, 0);
  const T_OK_START = bj(2026, 12, 6, 16, 30);
  const T_OK_FIT = bj(2026, 12, 6, 16, 50);
  const T_OK_CLOSE = bj(2026, 12, 6, 17, 10);
  goto(T_OK_BOOK);
  await cmd('desk1', 'visit-book', {
    id: 'v-ok', order: 'o1', type: 'fitting', bay: 'r1', person: 'fit2',
    starts: T_OK_START, ends: T_OK_START + 2700, accessible: false
  });
  goto(T_OK_START);
  await cmd('desk1', 'visit-arrive', {id: 'v-ok', revision: 1});
  goto(T_OK_FIT);
  const fOk = await cmd('fit2', 'fitting', {
    id: 'f-ok', order: 'o1', slot: 'v-ok', garment: 1, profile: 'm2',
    outcome: 'pass', adjustments: []
  });
  assert.equal(fOk.fitting.round, 3);
  assert.equal(fOk.fitting.outcome, 'pass');
  assert.equal(fOk.fitting.profile, 'm2');
  goto(T_OK_CLOSE);
  await cmd('fit2', 'visit-close', {
    id: 'v-ok', revision: 2, outcome: 'finished', reason: '更正部件 sleeve 复验通过（新到店凭据 v-ok，fit2）'
  });

  goto(times.T_FINAL);
  // 更正验证全部办结后，为外套2保留/确认其 12-08 首次试身时段（系统同一订单同时只允许一个
  // 未结试身预约，故放在 v-dx/v-ok 均办结之后登记；该预约此后保持 booked）。
  await cmd('desk1', 'visit-book', {
    id: 'v-g2-plan', order: 'o1', type: 'fitting', bay: 'r1', person: 'fit2',
    starts: times.T_G2_START, ends: times.T_G2_START + 2700, accessible: false
  });
  const production = await q('manager1', 'orders/o1/production');
  const interventionsView = await q('desk1', 'orders/o1/interventions');
  const correctionsView = await q('desk1', 'orders/o1/corrections');
  const quotesView = await q('desk1', 'orders/o1/quotes');
  const summary = await q('desk1', 'orders/o1/summary');
  const measurements = await q('fit1', 'measurements/c-lin');
  const cloth = await q('cut1', 'orders/o1/cloth');
  const history = await q('desk1', 'orders/o1/history?limit=100');
  // 范围隔离：兄弟订单 o-keep 的预约与工票未被更正流程触碰。
  const keepProduction = await q('manager1', 'orders/o-keep/production');
  const keepSummary = await q('desk1', 'orders/o-keep/summary');
  assert.equal(keepProduction.state, 'assembly');
  assert.equal(keepProduction.garments[0].tickets[0].id, w.keep.ticket);
  assert.equal(keepProduction.garments[0].tickets[0].state, 'done');
  assert.deepEqual(keepProduction.openFittings.map((a: any) => a.id), [w.keep.visit]);
  assert.equal(keepSummary.appointment.find((a: any) => a.id === w.keep.visit).status, 'booked');

  // ---- 不变量核对 ----
  assert.equal(production.state, 'fitting');
  const g1 = production.garments[0];
  const g2 = production.garments[1];
  assert.equal(g1.garment, 1);
  assert.equal(g2.garment, 2);
  assert.equal(g1.cutPieces, 3);
  assert.equal(g2.cutPieces, 0);
  assert.deepEqual(production.awaitingCut, [2]);
  const t1 = Object.fromEntries(g1.tickets.map((t: any) => [t.id, t]));
  assert.equal(t1['assembly-1'].state, 'done');
  assert.equal(t1['assembly-1'].phase, 'assembly');
  assert.equal(t1['adj-1'].state, 'done');
  assert.equal(t1['adj-1'].phase, 'adjustment');
  assert.deepEqual(t1['adj-1'].parts, ['sleeve']);
  assert.deepEqual(g1.fittings.map((f: any) => [f.id, f.result, f.round]),
    [['f-old', 'pass', 1], ['f-dx', 'adjust', 2], ['f-ok', 'pass', 3]]);
  assert.equal(g2.tickets.length, 0);
  assert.equal(g2.fittings.length, 0);
  assert.equal(g2.canCut, true);
  assert.deepEqual(production.openFittings.map((a: any) => a.id), ['v-g2-plan']);
  assert.deepEqual(interventionsView.affected, []);
  assert.equal(interventionsView.items.length, 2);
  assert.ok(interventionsView.items.every((i: any) => i.resolvedAt !== null));
  assert.equal(correctionsView.corrections[0].status, 'approved');
  assert.equal(quotesView.length, 1);
  assert.equal(quotesView[0].total, q1.total);
  assert.equal(summary.price.quoted, q1.total);
  assert.equal(summary.price.paid, q1.deposit);
  assert.equal(summary.price.due, q1.total - q1.deposit);
  assert.equal(summary.price.correctionDelta, 25);
  assert.equal(summary.price.amendedTotal, q1.total + 25);
  assert.equal(summary.price.amendedDue, q1.total + 25 - q1.deposit);
  assert.deepEqual(measurements.filter((p: any) => p.latest).map((p: any) => p.id), ['m2']);
  const appt = Object.fromEntries(summary.appointment.map((a: any) => [a.id, a.status]));
  assert.equal(appt['v-old'], 'finished');
  assert.equal(appt['v-g2-plan'], 'booked');
  assert.equal(appt['v-dx'], 'finished');
  assert.equal(appt['v-ok'], 'finished');
  const histActions = history.items.map((e: any) => e.action);
  for (const a of ['correction-open', 'correction-approve', 'intervention-open', 'intervention-close',
    'fitting', 'visit-arrive', 'visit-close', 'ticket-start', 'ticket-done', 'cut', 'quote-accept']) {
    assert.ok(histActions.includes(a), '历史缺少动作 ' + a);
  }
  // 量体事件挂在顾客主体下，通过 /measurements 版本链核对（见 measurements 断言）。
  const rf1Cloth = cloth.rolls.find((r: any) => r.roll === 'rf1');
  const c1Sleeve = rf1Cloth.items.find((i: any) => i.quote === 'q1' && i.garment === 1 && i.part === 'sleeve');
  const c2Sleeve = rf1Cloth.items.find((i: any) => i.quote === 'q1' && i.garment === 2 && i.part === 'sleeve');
  assert.ok(c1Sleeve && c2Sleeve, 'cloth 视图缺少 q1 袖片');
  assert.equal(c1Sleeve.state, 'cut');
  assert.equal(c1Sleeve.to - c1Sleeve.from, sleeveOld);
  assert.equal(c2Sleeve.state, 'reserved');
  assert.equal(c2Sleeve.to - c2Sleeve.from, sleeveOld);
  const liveState = new Map<string, string>();
  for (const r of cloth.rolls) for (const i of r.items as any[])
    liveState.set(`${i.quote}:${i.garment}:${i.part}`, i.state);

  const reconciliation = {
    case: 'repairable',
    armStandingMm: 520, armRaisedMm: 540,
    sleeveNeedOldMm: sleeveOld, sleeveNeedNewMm: sleeveNew, requiredDeltaMm: 20,
    garment1: {
      role: '已落剪+初缝+旧试身通过',
      materials: {
        quotePieces: offer.pieces.filter((p: any) => p.garment === 1).map((p: any) => ({
          part: p.part, roll: p.roll, shade: checks.stock.find((r: any) => r.id === p.roll)?.shade ?? null,
          segmentMm: p.end - p.start, state: liveState.get('q1:' + p.garment + ':' + p.part) ?? p.state, frozenUnitPriceFenPerM: p.unitPrice, costFen: pieceCost(p, p.end - p.start)
        })),
        sleeveReserveMm: 30, verdict: '可修（余量30 ≥ 需放20）'
      },
      correction: {disposition: 'alter', ticket: 'adj-1', changedParts: ['sleeve'],
        newFitting: {visit: 'v-ok', fitter: 'fit2', fitting: 'f-ok', round: 3, profile: 'm2', outcome: 'pass'},
        oldCredential: {visit: 'v-old', fitting: 'f-old', outcome: 'pass', retained: true, reusedForNewVerification: false}},
      nextWork: '外套1更正复验已通过：下一项由 cut1/manager 办理 finish-issue 收尾票（changes 含全部版型部位），随后 finish 完工与 inspect1 独立质验',
      price: {contractTotalFen: q1.total, correctionDeltaFen: 0, customerVisibleQuotedFen: summary.price.quoted}
    },
    garment2: {
      role: '未裁剪，仍在布卷',
      materials: {
        quotePieces: offer.pieces.filter((p: any) => p.garment === 2).map((p: any) => ({
          part: p.part, roll: p.roll, shade: checks.stock.find((r: any) => r.id === p.roll)?.shade ?? null,
          segmentMm: p.end - p.start, state: liveState.get('q1:' + p.garment + ':' + p.part) ?? p.state, frozenUnitPriceFenPerM: p.unitPrice, costFen: pieceCost(p, p.end - p.start)
        })),
        newSleeveLengthMm: sleeveNew, sameShade: {
          shade: 'forest', rolls: [
            {roll: 'rf1', state: rf1.state, largestFreeMm: rf1.largest, usableMm: rf1.usable, unitPriceFenPerM: 1280},
            {roll: 'rf2', state: rf2.state, largestFreeMm: rf2.largest, usableMm: rf2.usable, unitPriceFenPerM: 1560}],
          navyRollExcluded: 'rn1(navy) 色批不同，不参与同色改版'
        },
        materialCheck: '通过：forest 同色连续可用段均 ≥ 新袖长850mm'
      },
      correction: {disposition: 'replan', profile: 'm2', intervention: 'iv-g2(closed)',
        retainedAppointment: {id: 'v-g2-plan', starts: w.times.T_G2_START ?? null, person: 'fit2', state: 'booked'}},
      nextWork: 'iv-g2 已解除且材料/定金齐备：下一项为 cut1 对 garment 2 办理 cut（按 corr-main 的 m2 袖长850mm 更正下料指令核对），随后发 assembly-2 车缝票；原保留的 v-g2-plan(12-08 fit2) 可作为其首次试身时段',
      price: {contractTotalShareNote: 'q1 总价含两件；g2 袖段 830→850mm 同色补料差价 +25 分已记入 corr-main 并经顾客认可',
        approvedDeltaFen: deltaG2Cost}
    },
    customerPrice: {
      currency: q1.currency,
      originalContractTotalFen: q1.total, originalContractTotal: fen(q1.total),
      depositPaidFen: q1.deposit, depositPaid: fen(q1.deposit),
      originalDueFen: q1.total - q1.deposit, originalDue: fen(q1.total - q1.deposit),
      approvedCorrectionDeltaFen: 25, approvedCorrectionDelta: fen(25),
      amendedTotalFen: q1.total + 25, amendedTotal: fen(q1.total + 25),
      amendedDueFen: q1.total + 25 - q1.deposit, amendedDue: fen(q1.total + 25 - q1.deposit),
      approvedNewDeadlineUnix: bj(2026, 12, 19, 18, 0), originalDeadlineUnix: T_DEADLINE
    },
    scopeIsolation: {
      siblingOrder: w.keep.order,
      untouchedTicket: {id: w.keep.ticket, state: keepProduction.garments[0].tickets[0].state},
      untouchedAppointment: {id: w.keep.visit, status: keepSummary.appointment.find((a: any) => a.id === w.keep.visit).status},
      o1UntouchedHistory: {oldVisit: 'v-old/finished', oldFitting: 'f-old/pass retained', assemblyTicket: 'assembly-1/done'}
    },
    evidence: {
      fOld: oldFitting, fDx: fDx.fitting, adjTicket: fDx.ticket, fOk: fOk.fitting,
      correction: correction, approved: approved.correction,
      production, interventionsView, correctionsView, summary, keepProduction, keepSummary,
      measurementHistory: measurements, historyActions: histActions
    },
    steps: w.steps
  };
  await h.cleanup();
  return reconciliation;
}

async function runNonRepairable() {
  const w = await seedWorld();
  const {h, cmd, q, goto, times, offer, q1} = w;
  const checks = await commonHoldsAndProbes(w, 58);
  const sleeveOld = sleeveNeed(520);
  const sleeveNew = sleeveNeed(580);
  assert.equal(sleeveOld, 830);
  assert.equal(sleeveNew, 890);
  const g1SleevePiece = offer.pieces.find((p: any) => p.garment === 1 && p.part === 'sleeve');
  const g2SleevePiece = offer.pieces.find((p: any) => p.garment === 2 && p.part === 'sleeve');
  const deltaG1 = pieceCost(g1SleevePiece, sleeveNew) - pieceCost(g1SleevePiece, sleeveOld);
  const deltaG2 = pieceCost(g2SleevePiece, sleeveNew) - pieceCost(g2SleevePiece, sleeveOld);
  assert.equal(deltaG1, 77);
  assert.equal(deltaG2, 77);

  goto(times.T_CORR);
  // 错误处置：余量只有版型标准 30mm，却申请 alter（需 +60）→ 服务端拒绝。
  await cmd('fit1', 'correction-open', {
    id: 'corr-wrong-alter', order: 'o1', profile: 'm2',
    detail: '试图把余量不足的 g1 袖片仍走修整', priceDelta: 0,
    items: [{garment: 1, parts: ['sleeve'], disposition: 'alter', reserve: 30}]
  }, 'allowance-insufficient');

  const corr = await cmd('fit1', 'correction-open', {
    id: 'corr-main', order: 'o1', profile: 'm2',
    detail: '补量差值+60mm 超过 g1 已裁袖片可放余量30mm：g1 明确走重裁；g2 未裁按890mm改版。同色 forest 料核对充足。',
    priceDelta: deltaG1 + deltaG2, newDeadline: bj(2026, 12, 20, 18, 0),
    items: [
      {garment: 1, parts: ['sleeve'], disposition: 'recut', reserve: 30, intervention: 'iv-g1',
        note: '余量30 < 需放60，修整不可行；须按890mm 重裁袖片（同色 rf1/rf2）或由顾客接受旧52cm规格'},
      {garment: 2, parts: ['sleeve'], disposition: 'replan', reserve: 0, intervention: 'iv-g2',
        note: '未裁，按新袖长890mm 改版；forest 连续料充足'}
    ]
  });
  const correction = corr.correction;
  assert.equal(correction.items[0].disposition, 'recut');
  assert.equal(correction.items[0].requiredDelta, 60);
  assert.equal(correction.items[0].allowanceSufficient, false);
  assert.equal(correction.items[0].materialSufficient, true);
  assert.deepEqual(correction.items[0].refitParts, ['sleeve']);
  assert.equal(correction.items[1].requiredDelta, 60);
  assert.equal(correction.proposedPriceDelta, 154);

  goto(times.T_APPROVE);
  const approved = await cmd('manager1', 'correction-approve', {
    id: 'corr-main',
    statement: '顾客 c-lin 现场选择：外套1不接受旧规格，同意按抬臂尺寸重裁袖片（认可同色料差价77分及重裁重做安排）；外套2按890mm制作（差价77分）；合计差价154分；认可新工期 2026-12-20 18:00。'
  });
  assert.equal(approved.correction.status, 'approved');
  assert.equal(approved.correction.priceDelta, 154);

  goto(times.T_CLOSE_IV);
  await cmd('manager1', 'intervention-close', {
    id: 'iv-g1', resolution: '余量不足判定属实且顾客已认可重裁方案、差价154分与12-20工期；解除冻结，g1 袖片转重裁流程，重裁后重新初缝并安排新试身验证'
  });
  await cmd('manager1', 'intervention-close', {
    id: 'iv-g2', resolution: '顾客认可 g2 按890mm新尺寸落剪；同色料充足，解除 cut 冻结'
  });

  goto(times.T_REUSE);
  await cmd('fit1', 'fitting', {
    id: 'f-reuse-old', order: 'o1', slot: 'v-old', garment: 1, profile: 'm2',
    outcome: 'pass', adjustments: []
  }, 'fitting-visit');

  goto(times.T_FINAL);
  await cmd('desk1', 'visit-book', {
    id: 'v-g2-plan', order: 'o1', type: 'fitting', bay: 'r1', person: 'fit2',
    starts: times.T_G2_START, ends: times.T_G2_START + 2700, accessible: false
  });
  const production = await q('manager1', 'orders/o1/production');
  const summary = await q('desk1', 'orders/o1/summary');
  const correctionsView = await q('desk1', 'orders/o1/corrections');
  const keepProduction = await q('manager1', 'orders/o-keep/production');
  const keepSummary = await q('desk1', 'orders/o-keep/summary');
  assert.deepEqual(production.garments[0].tickets.map((t: any) => t.id), ['assembly-1']);
  assert.deepEqual(production.garments[0].fittings.map((f: any) => f.id), ['f-old']);
  assert.equal(production.garments[1].canCut, true);
  assert.deepEqual(production.openFittings.map((a: any) => a.id), ['v-g2-plan']);
  assert.equal(summary.price.correctionDelta, 154);
  assert.equal(summary.price.amendedTotal, q1.total + 154);
  assert.equal(correctionsView.corrections[0].status, 'approved');
  assert.equal(keepProduction.garments[0].tickets[0].state, 'done');
  assert.deepEqual(keepProduction.openFittings.map((a: any) => a.id), [w.keep.visit]);
  assert.equal(keepSummary.appointment.find((a: any) => a.id === w.keep.visit).status, 'booked');

  const reconciliation = {
    case: 'nonrepairable',
    armStandingMm: 520, armRaisedMm: 580,
    sleeveNeedOldMm: sleeveOld, sleeveNeedNewMm: sleeveNew, requiredDeltaMm: 60,
    decisionRule: '已裁袖片可放余量(版型 allowance=30mm 经实物复核) < 所需差值60mm → 禁止 alter；correction-open(alter) 被服务端以 allowance-insufficient 拒绝',
    garment1: {
      materials: offer.pieces.filter((p: any) => p.garment === 1).map((p: any) => ({
        part: p.part, roll: p.roll, segmentMm: p.end - p.start, state: p.state, unitPriceFenPerM: p.unitPrice
      })),
      verdict: '不可修整 → 明确重裁（corr-main disposition=recut，已顾客认可）',
      recutSleeve: {newLengthMm: sleeveNew, sameShadeOptions: correction.items[0].material[0].options,
        materialDeltaFen: deltaG1},
      oldCredential: {visit: 'v-old', fitting: 'f-old', note: '旧通过凭据保留可查；不得替代重裁后的新验证（复用 v-old 被 fitting-visit 拒绝）'},
      nextWork: '为 g1 sleeve 开立重裁/重做工票：从 rf1/rf2(forest) 取 890mm 同色新段重裁袖片，重新车缝后预约全新到店试身（按 sleeve 部件重试），再走收尾/质验',
      price: {contractTotalFen: q1.total, approvedDeltaFen: deltaG1}
    },
    garment2: {
      materials: offer.pieces.filter((p: any) => p.garment === 2).map((p: any) => ({
        part: p.part, roll: p.roll, segmentMm: p.end - p.start, state: p.state, unitPriceFenPerM: p.unitPrice
      })),
      verdict: '未裁 → corr-main disposition=replan，按890mm新尺寸落剪；同色材料核对通过',
      nextWork: 'cut garment 2（m2 新袖长890mm）→ assembly-2 → 首次试身可沿用保留的 v-g2-plan 时段或另约',
      price: {approvedDeltaFen: deltaG2}
    },
    customerPrice: {
      currency: q1.currency, originalContractTotalFen: q1.total,
      depositPaidFen: q1.deposit,
      approvedCorrectionDeltaFen: 154, amendedTotalFen: q1.total + 154,
      approvedNewDeadlineUnix: bj(2026, 12, 20, 18, 0)
    },
    boundaryGuards: {
      wrongAlterRejected: 'allowance-insufficient',
      silentRequoteRejected: 'order-state',
      blanketCancelRejected: 'cancellation',
      oldVisitRearriveRejected: 'appointment-stale',
      oldCredentialReuseRejected: 'fitting-visit',
      staleMeasurementBranchRejected: 'measurement-stale',
      g2CutWhileHeldRejected: 'intervention'
    },
    scopeIsolation: {
      siblingOrder: w.keep.order,
      untouchedTicket: {id: w.keep.ticket, state: keepProduction.garments[0].tickets[0].state},
      untouchedAppointment: {id: w.keep.visit, status: keepSummary.appointment.find((a: any) => a.id === w.keep.visit).status}
    },
    evidence: {correction, approved: approved.correction, production, summary, correctionsView,
      keepProduction, keepSummary},
    steps: w.steps
  };
  await h.cleanup();
  return reconciliation;
}

function printSummary(a: any, b: any) {
  const line = '='.repeat(78);
  console.log('\n' + line);
  console.log('情景 A：可修分支（g1 余量够用 → 修整 + 全新试身复验；g2 未裁改版）');
  console.log(line);
  for (const g of [a.garment1, a.garment2]) {
    console.log(`\n[${g.role}]`);
    for (const m of g.materials.quotePieces ?? g.materials) {
      if (m?.part) console.log(`  材料 ${m.part.padEnd(7)} ${m.roll}  ${m.segmentMm}mm  state=${m.state}  冻结单价=${m.frozenUnitPriceFenPerM ?? m.unitPriceFenPerM ?? m.unitPrice}分/米  成本=${m.costFen ?? '—'}分`);
    }
    if (g.materials.sleeveReserveMm !== undefined) console.log(`  余量判定：${g.materials.verdict}`);
    if (g.materials.sameShade) console.log(`  同色核对：${g.materials.materialCheck}`);
    if (g.correction) console.log(`  更正处置：${g.correction.disposition}${g.correction.ticket ? '，工票 ' + g.correction.ticket : ''}；重试部件 ${JSON.stringify(g.correction.changedParts ?? g.correction.refitParts ?? [])}；新验证 ${g.correction.newFitting?.visit ?? '—'}`);
    console.log(`  下一项可办工作：${g.nextWork}`);
  }
  console.log('\n顾客看到的价款（情景 A）：');
  console.log(`  原约定 q1 总价 ${a.customerPrice.originalContractTotal}（${a.customerPrice.originalContractTotalFen} 分）`);
  console.log(`  已付定金 ${a.customerPrice.depositPaid}；原尾款 ${a.customerPrice.originalDue}`);
  console.log(`  顾客认可更正差价 +${a.customerPrice.approvedCorrectionDelta} → 更正后总价 ${a.customerPrice.amendedTotal}，更正后尾款 ${a.customerPrice.amendedDue}`);
  console.log(`  认可新工期 Unix=${a.customerPrice.approvedNewDeadlineUnix}（2026-12-19 18:00 北京）`);

  console.log('\n' + line);
  console.log('情景 B：不可修分支（差值 60mm > 余量 30mm → 拒绝修整，明确重裁；认可差价/工期）');
  console.log(line);
  console.log(`\n决策：${b.decisionRule}`);
  for (const key of ['garment1', 'garment2']) {
    const g = b[key];
    console.log(`\n[${key === 'garment1' ? '外套1（已裁）' : '外套2（未裁）'}] ${g.verdict}`);
    console.log(`  下一项可办工作：${g.nextWork}`);
    console.log(`  本件认可差价：+${fen(g.price.approvedDeltaFen)}${g.price.contractTotalFen ? `；订单原合同总价 ${fen(g.price.contractTotalFen)}（两件合计，见顾客价款）` : ''}`);
  }
  console.log(`\n顾客价款（情景 B）：合同 ${fen(b.customerPrice.originalContractTotalFen)} + 认可差价 ${fen(b.customerPrice.approvedCorrectionDeltaFen)} = ${fen(b.customerPrice.amendedTotalFen)}；新工期 2026-12-20 18:00`);
  console.log('\n边界守卫全部按预期触发：', JSON.stringify(b.boundaryGuards, null, 0));
  console.log('\n报告已写入：' + REPORT_PATH);
}

async function main() {
  const repairable = await runRepairable();
  const nonRepairable = await runNonRepairable();
  const report = {
    task: 'pq-20261205-001-001',
    generatedAt: new Date().toISOString(),
    system: 'atelier-order-workbench (HTTP + SQLite, 真实命令栈)',
    cases: {repairable, nonRepairable}
  };
  mkdirSync(dirname(REPORT_PATH), {recursive: true});
  writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');
  printSummary(repairable, nonRepairable);
  console.log('\nSCENARIO OK: 两个分支的全部断言通过。');
}

main().catch(error => {
  console.error('\nSCENARIO FAILED:', error instanceof Error ? error.stack : error);
  process.exit(1);
});
