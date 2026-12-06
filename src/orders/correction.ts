import type {Context, Correction, CorrectionItem, CorrectionMaterialCheck, Pattern, Quote} from '../model.js';
import type {Ledger} from '../ledger.js';
import {choice, key, list, number, object, requireThat, role, text, time, unique} from '../input.js';
import {acceptedQuote, orderFor, quotePieces} from './commitments.js';
import {deriveNeeds, readProfile} from './specification.js';
import {freeRanges, livePieces} from '../stock/intervals.js';

type Disposition = CorrectionItem['disposition'];

interface ParsedItem {
  garment: number;
  parts: string[];
  disposition: Disposition;
  reserve: number;
  intervention: string | null;
  note: string | null;
}

function parseItem(raw: unknown, quantity: number, pattern: Pattern): ParsedItem {
  const d = object(raw, ['garment', 'parts', 'disposition', 'reserve'], ['intervention', 'note']);
  const garment = number(d.garment, '更正衣件序号', 1, quantity);
  const parts = unique(list(d.parts, 1, 12, v => key(v, '更正部位')), v => v);
  const codes = new Set(pattern.parts.map(p => p.code));
  requireThat(parts.every(p => codes.has(p)), 'correction-part', '更正部位不在该版型中');
  const disposition = choice(d.disposition, ['alter', 'recut', 'replan', 'accept-old'] as const, '更正处置');
  const reserve = number(d.reserve, '现有余量毫米', 0, 5000);
  const intervention = d.intervention === undefined || d.intervention === null
    ? null : key(d.intervention, '关联例外');
  const note = d.note === undefined || d.note === null ? null : text(d.note, '实物核对说明', 420);
  return {garment, parts, disposition, reserve, intervention, note};
}

/**
 * Read-only same-colour material feasibility for the corrected lengths.
 * The required shade is the shade of the garment's already allocated piece
 * for the same part, so the replacement stays colour-matched to the coat.
 */
function assessMaterial(store: Ledger, at: number, quote: Quote, pattern: Pattern,
                        newLengths: Map<string, number>, garment: number, parts: string[]) {
  const checks: CorrectionMaterialCheck[] = [];
  for (const partCode of parts) {
    const pp = pattern.parts.find(p => p.code === partCode);
    requireThat(pp, 'correction-part', '版型缺少部位：' + partCode);
    const own = quotePieces(store, quote).find(p => p.garment === garment && p.part === partCode);
    const shade = own ? store.get('rolls', own.roll).shade : null;
    const requiredLength = newLengths.get(partCode) ?? 0;
    const options = store.list('rolls', quote.location)
      .filter(r => r.state === 'available' && r.clothClass === pp.clothClass &&
        (shade === null || r.shade === shade))
      .map(roll => {
        const taken = [...roll.blocks, ...livePieces(store, roll.id, at)];
        const free = freeRanges(roll.length, taken);
        const largest = Math.max(0, ...free.map(r => r.end - r.start));
        return {roll: roll.id, shade: roll.shade, free: largest};
      })
      .filter(o => o.free >= requiredLength)
      .sort((a, b) => b.free - a.free || a.roll.localeCompare(b.roll));
    checks.push({
      part: partCode, clothClass: pp.clothClass, shade, requiredLength,
      sufficient: options.length > 0, options: options.slice(0, 5)
    });
  }
  return checks;
}

export function openCorrection(store: Ledger, ctx: Context, raw: unknown): {correction: Correction} {
  role(ctx.actor, 'desk', 'manager', 'fitter');
  const d = object(raw, ['id', 'order', 'profile', 'detail', 'items', 'priceDelta'], ['newDeadline']);
  const id = key(d.id, '更正编号');
  const order = orderFor(store, ctx, d.order);
  requireThat(!['intake', 'cancelled', 'delivered'].includes(order.state),
    'correction-stage', '订单尚未受理或已结案，不能登记局部更正');
  const quote = acceptedQuote(store, order);
  const profile = readProfile(store, key(d.profile, '新量体版本'), order.customer);
  requireThat(profile.id !== quote.profile, 'correction-basis', '局部更正必须引用新的量体版本');
  requireThat(profile.at > (quote.acceptedAt ?? quote.offeredAt),
    'correction-measure-time', '新量体记录须发生在报价确认之后');
  const pattern = store.get('patterns', quote.pattern);
  const newNeeds = deriveNeeds(profile, pattern);
  const newLengths = new Map(newNeeds.map(n => [n.part, n.length]));
  const priceDelta = number(d.priceDelta, '拟认差价(分)', 0, 100000000);
  const newDeadline = d.newDeadline === undefined || d.newDeadline === null
    ? null : time(d.newDeadline, '拟认新工期');
  if (newDeadline !== null) requireThat(newDeadline > ctx.at, 'correction-deadline', '新工期须在受理之后');
  const detail = text(d.detail, '更正事实', 420);
  const parsed = list(d.items, 1, quote.quantity, v => parseItem(v, quote.quantity, pattern));
  const garmentPieces = (garment: number) => quotePieces(store, quote).filter(p => p.garment === garment);

  const items: CorrectionItem[] = parsed.map(p => {
    const pieces = garmentPieces(p.garment);
    const hasCut = pieces.some(p => p.state === 'cut');
    const basisLengths: Record<string, number> = {};
    const nextLengths: Record<string, number> = {};
    let requiredDelta = 0;
    for (const part of p.parts) {
      const basis = quote.needs.find(n => n.part === part);
      requireThat(basis, 'correction-part', '原报价没有该部位用料：' + part);
      const next = newLengths.get(part) ?? basis.length;
      basisLengths[part] = basis.length;
      nextLengths[part] = next;
      requiredDelta = Math.max(requiredDelta, Math.max(0, next - basis.length));
    }
    const material = assessMaterial(store, ctx.at, quote, pattern, newLengths, p.garment, p.parts);
    const materialSufficient = material.every(m => m.sufficient);

    if (p.disposition === 'alter') {
      requireThat(hasCut, 'correction-disposition', '未落剪衣件不能走修整，应按新尺寸落剪');
      requireThat(requiredDelta > 0, 'correction-delta', '新尺寸相对原依据没有变长，无需修整');
      requireThat(p.reserve >= requiredDelta, 'allowance-insufficient',
        '现有余量 ' + p.reserve + 'mm 小于所需 ' + requiredDelta + 'mm，不能修整，须重裁或协商接受旧规格');
    } else if (p.disposition === 'recut') {
      requireThat(hasCut, 'correction-disposition', '重裁只适用于已落剪衣件');
    } else if (p.disposition === 'replan') {
      requireThat(!hasCut, 'correction-disposition', '已落剪衣件不能按未裁改版处理');
      requireThat(materialSufficient, 'material-short', '没有满足同色连贯长度的可用材料，须补料或协商');
    }
    if (p.disposition === 'recut') {
      requireThat(materialSufficient, 'material-short', '重裁所需同色材料不足，须补料或协商');
    }
    if (p.intervention) {
      const iv = store.get('interventions', p.intervention);
      requireThat(iv.order === order.id && iv.garment === p.garment &&
        iv.category === 'size-dispute' && iv.resolvedAt === null,
        'correction-intervention', '须关联本衣件未结的尺寸争议例外');
    }
    const refitParts = p.disposition === 'accept-old' ? [] : [...p.parts];
    return {
      garment: p.garment, parts: p.parts, disposition: p.disposition,
      basisLengths, newLengths: nextLengths, requiredDelta, reserve: p.reserve,
      allowanceSufficient: p.disposition === 'alter' ? p.reserve >= requiredDelta
        : p.disposition === 'recut' ? p.reserve >= requiredDelta : false,
      material, materialSufficient, refitParts, intervention: p.intervention, note: p.note
    };
  });

  const row: Correction = {
    id, order: order.id, profile: profile.id, basisProfile: quote.profile, detail, items,
    proposedPriceDelta: priceDelta, proposedNewDeadline: newDeadline,
    priceDelta: 0, newDeadline: null, status: 'registered',
    openedBy: ctx.actor.id, openedAt: ctx.at, approval: null, approvedBy: null, approvedAt: null
  };
  store.insert('corrections', row, order.id);
  return {correction: row};
}

export function approveCorrection(store: Ledger, ctx: Context, raw: unknown): {correction: Correction} {
  role(ctx.actor, 'manager');
  const d = object(raw, ['id', 'statement']);
  const row = store.get('corrections', key(d.id, '更正编号'));
  const order = orderFor(store, ctx, row.order);
  requireThat(row.status === 'registered', 'correction-state', '更正已确认，不能重复确认');
  requireThat(row.openedBy !== ctx.actor.id, 'correction-independence', '受理人与顾客认可确认人须为不同人员');
  requireThat(!['cancelled', 'delivered'].includes(order.state), 'order-state', '订单已结案');
  const statement = text(d.statement, '顾客认可说明', 420);
  const updated: Correction = {
    ...row,
    status: 'approved',
    priceDelta: row.proposedPriceDelta,
    newDeadline: row.proposedNewDeadline,
    approval: {customer: order.customer, statement, at: ctx.at, by: ctx.actor.id},
    approvedBy: ctx.actor.id,
    approvedAt: ctx.at
  };
  return {correction: store.update('corrections', updated)};
}

export function correctionDesk(store: Ledger, orderId: string) {
  const rows = store.list('corrections', orderId).sort((a, b) => a.openedAt - b.openedAt || a.id.localeCompare(b.id));
  const approvedDelta = rows.filter(r => r.status === 'approved').reduce((n, r) => n + r.priceDelta, 0);
  const proposedDelta = rows.filter(r => r.status === 'registered').reduce((n, r) => n + r.proposedPriceDelta, 0);
  return {order: orderId, corrections: rows, approvedDelta, proposedDelta};
}
