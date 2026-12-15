import crypto from 'crypto';
import { asc, count, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  feriaSessions,
  orders,
  packRules,
  packs,
  posSales,
  skus,
  stockMovements,
  systemSettings,
} from '../src/db/schema.ts';
import type {
  FeriaSessionRecord,
  OrderChannel,
  OrderItemRecord,
  OrderItemSelectionRecord,
  OrderRecord,
  PackRecord,
  PackRuleRecord,
  PackRuleType,
  PackView,
  POSDocumentType,
  POSPaymentMethod,
  POSSaleRecord,
  SKURecord,
  SKUView,
  StockMovementRecord,
  SystemSettings,
} from './types.ts';

export class DomainError extends Error {
  status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.name = 'DomainError';
    this.status = status;
  }
}

export function defaultSystemSettings(): SystemSettings {
  return {
    reserveExpirationMinutes: 30,
    globalMinStockThreshold: 25,
    expirationAlertDays: 30,
    targetMarginPct: 42,
    defaultShippingCostCLP: 4990,
    sessionDurationHours: 12,
  };
}

export function toSKUView(sku: SKURecord): SKUView {
  return {
    ...sku,
    stockDisponible: sku.stockFisico - sku.stockReservadoOnline - sku.stockEnFeria,
  };
}

export function mapPackRuleRow(r: typeof packRules.$inferSelect): PackRuleRecord {
  const ruleType = r.ruleType as PackRuleType;
  const rawValues = Array.isArray(r.matchValues) ? r.matchValues : [];
  const matchValues =
    rawValues.length > 0
      ? rawValues
      : (ruleType === 'brand' || ruleType === 'category') && r.matchValue
        ? [r.matchValue]
        : [];
  const allowedSkuIds = Array.isArray(r.allowedSkuIds) ? r.allowedSkuIds : [];
  return {
    id: r.id,
    ruleType,
    skuId: r.skuId ?? undefined,
    label: r.label || undefined,
    matchValue: r.matchValue,
    matchValues,
    allowedSkuIds,
    requiredQty: r.requiredQty,
  };
}

export function getRuleDisplayName(rule: PackRuleRecord): string {
  if (rule.label && rule.label.trim()) return rule.label.trim();
  if (rule.ruleType === 'sku') return rule.matchValue;
  if (rule.ruleType === 'custom') {
    const count = rule.allowedSkuIds?.length ?? 0;
    return count > 0 ? `Selección personalizada (${count} productos)` : rule.matchValue;
  }
  const values =
    rule.matchValues && rule.matchValues.length > 0
      ? rule.matchValues
      : rule.matchValue
        ? [rule.matchValue]
        : [];
  return values.join(' + ') || rule.matchValue;
}

export function matchesPackRule(
  sku: Pick<SKURecord, 'id' | 'brand' | 'category'>,
  rule: PackRuleRecord
): boolean {
  if (rule.ruleType === 'sku') {
    return Boolean(rule.skuId && sku.id === rule.skuId);
  }
  const allowed = rule.allowedSkuIds ?? [];
  if (rule.ruleType === 'custom') {
    return allowed.includes(sku.id);
  }
  if (allowed.length > 0 && !allowed.includes(sku.id)) {
    return false;
  }
  const targets = (
    rule.matchValues && rule.matchValues.length > 0
      ? rule.matchValues
      : rule.matchValue
        ? [rule.matchValue]
        : []
  )
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);

  if (targets.length === 0) return false;
  if (rule.ruleType === 'brand') {
    return targets.includes(sku.brand.trim().toLowerCase());
  }
  return targets.includes(sku.category.trim().toLowerCase());
}

export function toPackView(pack: PackRecord, allSkus: SKURecord[]): PackView {
  const activeSkus = allSkus.filter((s) => s.active).map(toSKUView);
  let minConfigurable = Number.MAX_SAFE_INTEGER;

  const resolvedRules = (pack.rules || []).map((rule) => {
    const matching = activeSkus
      .filter((s) => matchesPackRule(s, rule))
      .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
    const pool = matching.reduce((acc, s) => acc + Math.max(0, s.stockDisponible), 0);
    const possible = rule.requiredQty > 0 ? Math.floor(pool / rule.requiredQty) : 0;
    if (possible < minConfigurable) minConfigurable = possible;

    return {
      ...rule,
      label: getRuleDisplayName(rule),
      totalAvailablePool: pool,
      matchingSkus: matching.map((m) => ({
        skuId: m.id,
        skuCode: m.skuCode,
        brand: m.brand,
        name: m.name,
        flavor: m.flavor,
        weightGrams: m.weightGrams,
        category: m.category,
        unitCostCLP: m.unitCostCLP,
        expiresAt: m.expiresAt,
        stockDisponible: Math.max(0, m.stockDisponible),
      })),
    };
  });

  return {
    ...pack,
    packsDisponibles:
      resolvedRules.length === 0 || minConfigurable === Number.MAX_SAFE_INTEGER ? 0 : minConfigurable,
    resolvedRules,
  };
}

export interface ReserveOrderItemInput {
  itemType: 'sku' | 'pack';
  skuId?: string;
  packId?: string;
  quantity: number;
  autoFill?: boolean;
  selections?: Array<{ ruleId?: string; skuId: string; quantity: number }>;
}

export interface CreateOrderInput {
  channel: OrderChannel;
  customerName: string;
  customerPhone: string;
  shippingRegion: string;
  shippingAddress?: string;
  shippingCostCLP?: number;
  discountCLP?: number;
  notes?: string;
  reserveMinutes?: number;
  items: ReserveOrderItemInput[];
}

export function computeOrderReservationPlan(params: {
  allSkus: SKURecord[];
  allPacks: PackRecord[];
  input: CreateOrderInput;
  defaultReserveMinutes: number;
  nextSequenceNumber: number;
}): {
  order: OrderRecord;
  skuDemand: Map<string, number>;
  movements: StockMovementRecord[];
  actorEmail?: string;
} {
  const { allSkus, allPacks, input, defaultReserveMinutes, nextSequenceNumber } = params;

  if (!input.items || input.items.length === 0) {
    throw new DomainError('El pedido debe incluir al menos un ítem.', 400);
  }
  if (!input.customerName?.trim() || !input.customerPhone?.trim()) {
    throw new DomainError('Nombre y teléfono del cliente son obligatorios.', 400);
  }

  const skuById = new Map<string, SKURecord>();
  const availMap = new Map<string, number>();
  for (const s of allSkus) {
    if (s.active) {
      skuById.set(s.id, s);
      availMap.set(s.id, s.stockFisico - s.stockReservadoOnline - s.stockEnFeria);
    }
  }
  const packById = new Map<string, PackRecord>();
  for (const p of allPacks) {
    if (p.active) packById.set(p.id, p);
  }

  const fefoSkus = Array.from(skuById.values()).sort(
    (a, b) => a.expiresAt.localeCompare(b.expiresAt) || a.id.localeCompare(b.id)
  );

  const skuDemand = new Map<string, number>();
  const orderItems: OrderItemRecord[] = [];
  let itemsSubtotalCLP = 0;

  for (const item of input.items) {
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new DomainError('La cantidad debe ser un entero mayor a 0.', 400);
    }

    if (item.itemType === 'sku') {
      const sku = item.skuId ? skuById.get(item.skuId) : undefined;
      if (!sku) throw new DomainError('SKU no encontrado o inactivo.', 404);
      const avail = availMap.get(sku.id) ?? 0;
      if (avail < item.quantity) {
        throw new DomainError(
          `Stock insuficiente para ${sku.brand} ${sku.name} ${sku.flavor} (${sku.weightGrams}g): disponible ${avail}, solicitado ${item.quantity}.`,
          409
        );
      }
      availMap.set(sku.id, avail - item.quantity);
      skuDemand.set(sku.id, (skuDemand.get(sku.id) ?? 0) + item.quantity);
      itemsSubtotalCLP += sku.salePriceCLP * item.quantity;
      orderItems.push({
        id: `oi-${crypto.randomUUID().slice(0, 8)}`,
        itemType: 'sku',
        skuId: sku.id,
        itemName: `${sku.brand} ${sku.name} ${sku.flavor} ${sku.weightGrams}g`,
        quantity: item.quantity,
        unitPriceCLP: sku.salePriceCLP,
      });
    } else if (item.itemType === 'pack') {
      const pack = item.packId ? packById.get(item.packId) : undefined;
      if (!pack) throw new DomainError('Pack no encontrado o inactivo.', 404);
      if (!pack.rules || pack.rules.length === 0) {
        throw new DomainError(`El pack ${pack.name} no tiene reglas configuradas.`, 400);
      }

      const selections: OrderItemSelectionRecord[] = [];
      const hasExplicit = Boolean(item.selections && item.selections.length > 0);
      const useAutoFill = Boolean(item.autoFill) || !hasExplicit;

      if (useAutoFill) {
        for (const rule of pack.rules) {
          const needed = rule.requiredQty * item.quantity;
          if (rule.ruleType === 'sku' && rule.skuId) {
            const sku = skuById.get(rule.skuId);
            if (!sku) throw new DomainError('SKU fijo del pack no encontrado o inactivo.', 404);
            const avail = availMap.get(sku.id) ?? 0;
            if (avail < needed) {
              throw new DomainError(
                `Stock insuficiente para ${sku.brand} ${sku.name} ${sku.flavor} (${sku.weightGrams}g): disponible ${avail}, requerido ${needed}.`,
                409
              );
            }
            availMap.set(sku.id, avail - needed);
            skuDemand.set(sku.id, (skuDemand.get(sku.id) ?? 0) + needed);
            selections.push({
              id: `sel-${crypto.randomUUID().slice(0, 8)}`,
              ruleId: rule.id,
              skuId: sku.id,
              skuCode: sku.skuCode,
              brand: sku.brand,
              name: sku.name,
              flavor: sku.flavor,
              weightGrams: sku.weightGrams,
              quantity: needed,
              expiresAt: sku.expiresAt,
            });
          } else {
            let remaining = needed;
            for (const cand of fefoSkus) {
              if (remaining === 0) break;
              if (!matchesPackRule(cand, rule)) continue;
              const avail = availMap.get(cand.id) ?? 0;
              if (avail <= 0) continue;
              const take = Math.min(avail, remaining);
              availMap.set(cand.id, avail - take);
              remaining -= take;
              skuDemand.set(cand.id, (skuDemand.get(cand.id) ?? 0) + take);
              selections.push({
                id: `sel-${crypto.randomUUID().slice(0, 8)}`,
                ruleId: rule.id,
                skuId: cand.id,
                skuCode: cand.skuCode,
                brand: cand.brand,
                name: cand.name,
                flavor: cand.flavor,
                weightGrams: cand.weightGrams,
                quantity: take,
                expiresAt: cand.expiresAt,
              });
            }
            if (remaining > 0) {
              throw new DomainError(
                `Stock insuficiente para surtido FEFO de grupo "${getRuleDisplayName(rule)}": faltan ${remaining} u.`,
                409
              );
            }
          }
        }
      } else {
        const ruleTotals = new Map<string, number>();

        for (const rule of pack.rules) {
          if (rule.ruleType !== 'sku' || !rule.skuId) continue;
          const explicitlyProvided = item.selections!.some(
            (s) => (s.ruleId && s.ruleId === rule.id) || s.skuId === rule.skuId
          );
          if (!explicitlyProvided) {
            const needed = rule.requiredQty * item.quantity;
            const sku = skuById.get(rule.skuId);
            if (!sku) throw new DomainError('SKU fijo del pack no encontrado.', 404);
            const avail = availMap.get(sku.id) ?? 0;
            if (avail < needed) {
              throw new DomainError(
                `Stock insuficiente para SKU fijo ${sku.brand} ${sku.flavor} (${sku.weightGrams}g).`,
                409
              );
            }
            availMap.set(sku.id, avail - needed);
            skuDemand.set(sku.id, (skuDemand.get(sku.id) ?? 0) + needed);
            ruleTotals.set(rule.id, needed);
            selections.push({
              id: `sel-${crypto.randomUUID().slice(0, 8)}`,
              ruleId: rule.id,
              skuId: sku.id,
              skuCode: sku.skuCode,
              brand: sku.brand,
              name: sku.name,
              flavor: sku.flavor,
              weightGrams: sku.weightGrams,
              quantity: needed,
              expiresAt: sku.expiresAt,
            });
          }
        }

        for (const sel of item.selections!) {
          if (!Number.isInteger(sel.quantity) || sel.quantity <= 0) {
            throw new DomainError('Cada sabor seleccionado debe tener una cantidad entera positiva.', 400);
          }
          const sku = skuById.get(sel.skuId);
          if (!sku) {
            throw new DomainError('Uno de los SKUs seleccionados no existe o está inactivo.', 404);
          }
          const matchedRule = pack.rules.find((r) => {
            if (sel.ruleId && r.id !== sel.ruleId) return false;
            return matchesPackRule(sku, r);
          });
          if (!matchedRule) {
            throw new DomainError(
              `El producto ${sku.brand} ${sku.name} (${sku.flavor} ${sku.weightGrams}g) no corresponde a ninguna regla del pack.`,
              400
            );
          }
          const avail = availMap.get(sku.id) ?? 0;
          if (avail < sel.quantity) {
            throw new DomainError(
              `Stock insuficiente para ${sku.brand} ${sku.name} (${sku.flavor}): disponible ${avail}, solicitado ${sel.quantity}.`,
              409
            );
          }
          availMap.set(sku.id, avail - sel.quantity);
          skuDemand.set(sku.id, (skuDemand.get(sku.id) ?? 0) + sel.quantity);
          ruleTotals.set(matchedRule.id, (ruleTotals.get(matchedRule.id) ?? 0) + sel.quantity);
          selections.push({
            id: `sel-${crypto.randomUUID().slice(0, 8)}`,
            ruleId: matchedRule.id,
            skuId: sku.id,
            skuCode: sku.skuCode,
            brand: sku.brand,
            name: sku.name,
            flavor: sku.flavor,
            weightGrams: sku.weightGrams,
            quantity: sel.quantity,
            expiresAt: sku.expiresAt,
          });
        }

        for (const rule of pack.rules) {
          const expected = rule.requiredQty * item.quantity;
          const actual = ruleTotals.get(rule.id) ?? 0;
          if (actual !== expected) {
            throw new DomainError(
              `El grupo "${getRuleDisplayName(rule)}" exige exactamente ${expected} unidades (recibidas: ${actual}).`,
              400
            );
          }
        }
      }

      totalItemsCheck(selections);
      itemsSubtotalCLP += pack.salePriceCLP * item.quantity;
      orderItems.push({
        id: `oi-${crypto.randomUUID().slice(0, 8)}`,
        itemType: 'pack',
        packId: pack.id,
        itemName: pack.name,
        quantity: item.quantity,
        unitPriceCLP: pack.salePriceCLP,
        autoFill: useAutoFill,
        selections,
      });
    } else {
      throw new DomainError('Tipo de ítem inválido.', 400);
    }
  }

  const shippingCostCLP = Math.max(0, Math.round(Number(input.shippingCostCLP) || 0));
  const discountCLP = Math.max(0, Math.round(Number(input.discountCLP) || 0));
  const totalCLP = Math.max(0, itemsSubtotalCLP + shippingCostCLP - discountCLP);

  const now = new Date();
  const reserveMins =
    input.reserveMinutes && input.reserveMinutes > 0 ? input.reserveMinutes : defaultReserveMinutes;
  const orderNumber = `MLV-${now.getFullYear()}-${String(nextSequenceNumber).padStart(3, '0')}`;
  const orderId = `ord-${crypto.randomUUID().slice(0, 8)}`;

  const skuAllocations: Array<{ skuId: string; qty: number; unitCostCLP: number }> = [];
  const movements: StockMovementRecord[] = [];

  for (const [skuId, qty] of skuDemand.entries()) {
    const sku = skuById.get(skuId)!;
    skuAllocations.push({ skuId, qty, unitCostCLP: sku.unitCostCLP });
    movements.push({
      id: `mov-${crypto.randomUUID().slice(0, 8)}`,
      skuId: sku.id,
      skuName: `${sku.brand} ${sku.name} (${sku.flavor} ${sku.weightGrams}g)`,
      movementType: 'online_reserve',
      deltaFisico: 0,
      deltaOnline: qty,
      deltaFeria: 0,
      referenceId: orderId,
      actorEmail: '',
      note: `Reserva temporal ${orderNumber} (${input.channel})`,
      createdAt: now.toISOString(),
    });
  }

  const order: OrderRecord = {
    id: orderId,
    orderNumber,
    channel: input.channel || 'whatsapp_bot',
    customerName: input.customerName.trim(),
    customerPhone: input.customerPhone.trim(),
    shippingRegion: input.shippingRegion?.trim() || 'RM Santiago',
    shippingAddress: input.shippingAddress?.trim() || '',
    shippingCostCLP,
    discountCLP,
    status: 'pendiente_pago',
    totalCLP,
    paymentProofRef: '',
    notes: input.notes?.trim() || '',
    pickedLines: {},
    reservedUntil: new Date(now.getTime() + reserveMins * 60 * 1000).toISOString(),
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    items: orderItems,
    skuAllocations,
  };

  return { order, skuDemand, movements };
}

function totalItemsCheck(selections: OrderItemSelectionRecord[]) {
  if (selections.length === 0) {
    throw new DomainError('El pack debe incluir al menos un SKU asignado.', 400);
  }
}

export interface POSItemInput extends ReserveOrderItemInput {
  unitPriceCLP?: number;
}

export interface CreatePOSSaleInput {
  documentType?: POSDocumentType;
  paymentMethod: POSPaymentMethod;
  customerName?: string;
  discountCLP?: number;
  amountPaidCLP?: number;
  notes?: string;
  items: POSItemInput[];
}

const VALID_POS_DOCUMENTS: POSDocumentType[] = ['boleta', 'comprobante_interno'];
const VALID_POS_PAYMENTS: POSPaymentMethod[] = ['efectivo', 'tarjeta', 'transferencia', 'webpay'];
const POS_PAYMENT_LABELS: Record<POSPaymentMethod, string> = {
  efectivo: 'Efectivo',
  tarjeta: 'Tarjeta',
  transferencia: 'Transferencia',
  webpay: 'Webpay',
};

function resolveEffectivePOSUnitPrice(
  catalogPriceCLP: number,
  requestedPrice: unknown,
  actorRole: 'admin' | 'operador'
): number {
  if (requestedPrice === undefined || requestedPrice === null || requestedPrice === '') {
    return catalogPriceCLP;
  }
  const parsed = Math.round(Number(requestedPrice));
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10_000_000) {
    throw new DomainError('El precio unitario debe ser un monto válido mayor o igual a $0.', 400);
  }
  if (parsed !== catalogPriceCLP && actorRole !== 'admin') {
    throw new DomainError(
      'Solo usuarios con rol admin pueden modificar precios en el Punto de Venta.',
      403
    );
  }
  return parsed;
}

export function computePOSSalePlan(params: {
  allSkus: SKURecord[];
  allPacks: PackRecord[];
  input: CreatePOSSaleInput;
  nextSequenceNumber: number;
  actorEmail?: string;
  actorRole?: 'admin' | 'operador';
  nowIso?: string;
}): {
  sale: POSSaleRecord;
  skuDemand: Map<string, number>;
  movements: StockMovementRecord[];
} {
  const { allSkus, allPacks, input, nextSequenceNumber } = params;
  const actorRole: 'admin' | 'operador' = params.actorRole === 'admin' ? 'admin' : 'operador';

  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new DomainError('Agrega al menos un producto o pack para cobrar.', 400);
  }
  if (input.items.length > 100) {
    throw new DomainError('La venta POS admite hasta 100 líneas por ticket.', 400);
  }

  const documentType: POSDocumentType = input.documentType || 'boleta';
  if (!VALID_POS_DOCUMENTS.includes(documentType)) {
    throw new DomainError('Tipo de documento inválido.', 400);
  }
  if (!VALID_POS_PAYMENTS.includes(input.paymentMethod)) {
    throw new DomainError('Medio de pago POS inválido.', 400);
  }

  const skuById = new Map<string, SKURecord>();
  const availMap = new Map<string, number>();
  for (const s of allSkus) {
    if (s.active) {
      skuById.set(s.id, s);
      availMap.set(s.id, s.stockFisico - s.stockReservadoOnline - s.stockEnFeria);
    }
  }
  const packById = new Map<string, PackRecord>();
  for (const p of allPacks) {
    if (p.active) packById.set(p.id, p);
  }

  const fefoSkus = Array.from(skuById.values()).sort(
    (a, b) => a.expiresAt.localeCompare(b.expiresAt) || a.id.localeCompare(b.id)
  );

  const skuDemand = new Map<string, number>();
  const saleItems: OrderItemRecord[] = [];
  let subtotalCLP = 0;

  for (const item of input.items) {
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new DomainError('La cantidad debe ser un entero mayor a 0.', 400);
    }

    if (item.itemType === 'sku') {
      const sku = item.skuId ? skuById.get(item.skuId) : undefined;
      if (!sku) throw new DomainError('SKU no encontrado o inactivo.', 404);
      const avail = availMap.get(sku.id) ?? 0;
      if (avail < item.quantity) {
        throw new DomainError(
          `Stock insuficiente para ${sku.brand} ${sku.name} ${sku.flavor} (${sku.weightGrams}g): disponible ${avail}, solicitado ${item.quantity}.`,
          409
        );
      }
      availMap.set(sku.id, avail - item.quantity);
      skuDemand.set(sku.id, (skuDemand.get(sku.id) ?? 0) + item.quantity);
      const unitPriceCLP = resolveEffectivePOSUnitPrice(
        sku.salePriceCLP,
        item.unitPriceCLP,
        actorRole
      );
      subtotalCLP += unitPriceCLP * item.quantity;
      saleItems.push({
        id: `psi-${crypto.randomUUID().slice(0, 8)}`,
        itemType: 'sku',
        skuId: sku.id,
        itemName: `${sku.brand} ${sku.name} ${sku.flavor} ${sku.weightGrams}g`,
        quantity: item.quantity,
        unitPriceCLP,
      });
    } else if (item.itemType === 'pack') {
      const pack = item.packId ? packById.get(item.packId) : undefined;
      if (!pack) throw new DomainError('Pack no encontrado o inactivo.', 404);
      if (!pack.rules || pack.rules.length === 0) {
        throw new DomainError(`El pack ${pack.name} no tiene reglas configuradas.`, 400);
      }

      const selections: OrderItemSelectionRecord[] = [];
      const hasExplicit = Boolean(item.selections && item.selections.length > 0);
      const useAutoFill = Boolean(item.autoFill) || !hasExplicit;

      if (useAutoFill) {
        for (const rule of pack.rules) {
          const needed = rule.requiredQty * item.quantity;
          if (rule.ruleType === 'sku' && rule.skuId) {
            const sku = skuById.get(rule.skuId);
            if (!sku) throw new DomainError('SKU fijo del pack no encontrado o inactivo.', 404);
            const avail = availMap.get(sku.id) ?? 0;
            if (avail < needed) {
              throw new DomainError(
                `Stock insuficiente para ${sku.brand} ${sku.name} ${sku.flavor} (${sku.weightGrams}g): disponible ${avail}, requerido ${needed}.`,
                409
              );
            }
            availMap.set(sku.id, avail - needed);
            skuDemand.set(sku.id, (skuDemand.get(sku.id) ?? 0) + needed);
            selections.push({
              id: `sel-${crypto.randomUUID().slice(0, 8)}`,
              ruleId: rule.id,
              skuId: sku.id,
              skuCode: sku.skuCode,
              brand: sku.brand,
              name: sku.name,
              flavor: sku.flavor,
              weightGrams: sku.weightGrams,
              quantity: needed,
              expiresAt: sku.expiresAt,
            });
          } else {
            let remaining = needed;
            for (const cand of fefoSkus) {
              if (remaining === 0) break;
              if (!matchesPackRule(cand, rule)) continue;
              const avail = availMap.get(cand.id) ?? 0;
              if (avail <= 0) continue;
              const take = Math.min(avail, remaining);
              availMap.set(cand.id, avail - take);
              remaining -= take;
              skuDemand.set(cand.id, (skuDemand.get(cand.id) ?? 0) + take);
              selections.push({
                id: `sel-${crypto.randomUUID().slice(0, 8)}`,
                ruleId: rule.id,
                skuId: cand.id,
                skuCode: cand.skuCode,
                brand: cand.brand,
                name: cand.name,
                flavor: cand.flavor,
                weightGrams: cand.weightGrams,
                quantity: take,
                expiresAt: cand.expiresAt,
              });
            }
            if (remaining > 0) {
              throw new DomainError(
                `Stock insuficiente para surtido FEFO de grupo "${getRuleDisplayName(rule)}": faltan ${remaining} u.`,
                409
              );
            }
          }
        }
      } else {
        const ruleTotals = new Map<string, number>();

        for (const rule of pack.rules) {
          if (rule.ruleType !== 'sku' || !rule.skuId) continue;
          const explicitlyProvided = item.selections!.some(
            (s) => (s.ruleId && s.ruleId === rule.id) || s.skuId === rule.skuId
          );
          if (!explicitlyProvided) {
            const needed = rule.requiredQty * item.quantity;
            const sku = skuById.get(rule.skuId);
            if (!sku) throw new DomainError('SKU fijo del pack no encontrado.', 404);
            const avail = availMap.get(sku.id) ?? 0;
            if (avail < needed) {
              throw new DomainError(
                `Stock insuficiente para SKU fijo ${sku.brand} ${sku.flavor} (${sku.weightGrams}g).`,
                409
              );
            }
            availMap.set(sku.id, avail - needed);
            skuDemand.set(sku.id, (skuDemand.get(sku.id) ?? 0) + needed);
            ruleTotals.set(rule.id, needed);
            selections.push({
              id: `sel-${crypto.randomUUID().slice(0, 8)}`,
              ruleId: rule.id,
              skuId: sku.id,
              skuCode: sku.skuCode,
              brand: sku.brand,
              name: sku.name,
              flavor: sku.flavor,
              weightGrams: sku.weightGrams,
              quantity: needed,
              expiresAt: sku.expiresAt,
            });
          }
        }

        for (const sel of item.selections!) {
          if (!Number.isInteger(sel.quantity) || sel.quantity <= 0) {
            throw new DomainError('Cada sabor seleccionado debe tener una cantidad entera positiva.', 400);
          }
          const sku = skuById.get(sel.skuId);
          if (!sku) {
            throw new DomainError('Uno de los SKUs seleccionados no existe o está inactivo.', 404);
          }
          const matchedRule = pack.rules.find((r) => {
            if (sel.ruleId && r.id !== sel.ruleId) return false;
            return matchesPackRule(sku, r);
          });
          if (!matchedRule) {
            throw new DomainError(
              `El producto ${sku.brand} ${sku.name} (${sku.flavor} ${sku.weightGrams}g) no corresponde a ninguna regla del pack.`,
              400
            );
          }
          const avail = availMap.get(sku.id) ?? 0;
          if (avail < sel.quantity) {
            throw new DomainError(
              `Stock insuficiente para ${sku.brand} ${sku.name} (${sku.flavor}): disponible ${avail}, solicitado ${sel.quantity}.`,
              409
            );
          }
          availMap.set(sku.id, avail - sel.quantity);
          skuDemand.set(sku.id, (skuDemand.get(sku.id) ?? 0) + sel.quantity);
          ruleTotals.set(matchedRule.id, (ruleTotals.get(matchedRule.id) ?? 0) + sel.quantity);
          selections.push({
            id: `sel-${crypto.randomUUID().slice(0, 8)}`,
            ruleId: matchedRule.id,
            skuId: sku.id,
            skuCode: sku.skuCode,
            brand: sku.brand,
            name: sku.name,
            flavor: sku.flavor,
            weightGrams: sku.weightGrams,
            quantity: sel.quantity,
            expiresAt: sku.expiresAt,
          });
        }

        for (const rule of pack.rules) {
          const expected = rule.requiredQty * item.quantity;
          const actual = ruleTotals.get(rule.id) ?? 0;
          if (actual !== expected) {
            throw new DomainError(
              `El grupo "${getRuleDisplayName(rule)}" exige exactamente ${expected} unidades (recibidas: ${actual}).`,
              400
            );
          }
        }
      }

      totalItemsCheck(selections);
      const unitPriceCLP = resolveEffectivePOSUnitPrice(
        pack.salePriceCLP,
        item.unitPriceCLP,
        actorRole
      );
      subtotalCLP += unitPriceCLP * item.quantity;
      saleItems.push({
        id: `psi-${crypto.randomUUID().slice(0, 8)}`,
        itemType: 'pack',
        packId: pack.id,
        itemName: pack.name,
        quantity: item.quantity,
        unitPriceCLP,
        autoFill: useAutoFill,
        selections,
      });
    } else {
      throw new DomainError('Tipo de ítem inválido.', 400);
    }
  }

  const rawDiscount = input.discountCLP ?? 0;
  const discountCLP = Math.round(Number(rawDiscount));
  if (!Number.isFinite(discountCLP) || discountCLP < 0 || discountCLP > subtotalCLP) {
    throw new DomainError('El descuento debe estar entre $0 y el subtotal de la venta.', 400);
  }

  const totalCLP = subtotalCLP - discountCLP;
  let amountPaidCLP = totalCLP;
  let changeCLP = 0;

  if (input.paymentMethod === 'efectivo') {
    const providedPaid =
      input.amountPaidCLP === undefined || input.amountPaidCLP === null
        ? totalCLP
        : Math.round(Number(input.amountPaidCLP));
    if (!Number.isFinite(providedPaid) || providedPaid < totalCLP) {
      throw new DomainError(
        `El monto pagado en efectivo ($${providedPaid}) es menor al total ($${totalCLP}).`,
        400
      );
    }
    amountPaidCLP = providedPaid;
    changeCLP = providedPaid - totalCLP;
  }

  const nowDate = params.nowIso ? new Date(params.nowIso) : new Date();
  const nowIso = nowDate.toISOString();
  const saleId = `pos-${crypto.randomUUID().slice(0, 8)}`;
  const saleNumber = `POS-${nowDate.getFullYear()}-${String(nextSequenceNumber).padStart(4, '0')}`;
  const actorEmail = (params.actorEmail || '').trim();
  const paymentLabel = POS_PAYMENT_LABELS[input.paymentMethod];

  const skuAllocations: Array<{ skuId: string; qty: number; unitCostCLP: number }> = [];
  const movements: StockMovementRecord[] = [];

  for (const [skuId, qty] of skuDemand.entries()) {
    const sku = skuById.get(skuId)!;
    skuAllocations.push({ skuId, qty, unitCostCLP: sku.unitCostCLP });
    movements.push({
      id: `mov-${crypto.randomUUID().slice(0, 8)}`,
      skuId: sku.id,
      skuName: `${sku.brand} ${sku.name} (${sku.flavor} ${sku.weightGrams}g)`,
      movementType: 'pos_sale',
      deltaFisico: -qty,
      deltaOnline: 0,
      deltaFeria: 0,
      referenceId: saleId,
      actorEmail,
      note: `Venta POS ${saleNumber} · ${paymentLabel}`,
      createdAt: nowIso,
    });
  }

  const sale: POSSaleRecord = {
    id: saleId,
    saleNumber,
    documentType,
    paymentMethod: input.paymentMethod,
    customerName: input.customerName?.trim().slice(0, 120) || 'Cliente Presencial',
    subtotalCLP,
    discountCLP,
    totalCLP,
    amountPaidCLP,
    changeCLP,
    notes: input.notes?.trim().slice(0, 300) || '',
    status: 'completada',
    cashierEmail: actorEmail,
    items: saleItems,
    skuAllocations,
    createdAt: nowIso,
  };

  return { sale, skuDemand, movements };
}

let seedInitPromise: Promise<void> | null = null;

export async function ensureDatabaseSeeded(): Promise<void> {
  if (!seedInitPromise) {
    seedInitPromise = runSeedIfNeeded().catch((err) => {
      seedInitPromise = null;
      throw err;
    });
  }
  await seedInitPromise;
}

async function runSeedIfNeeded(): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const [settingsRow] = await tx
        .select()
        .from(systemSettings)
        .where(eq(systemSettings.id, 1))
        .for('update');

      if (settingsRow?.seeded) {
        return;
      }

      const existingSkus = await tx.select({ id: skus.id }).from(skus).limit(1);
      if (existingSkus.length > 0) {
        await tx
          .insert(systemSettings)
          .values({ id: 1, ...defaultSystemSettings(), seeded: true })
          .onConflictDoUpdate({
            target: systemSettings.id,
            set: { seeded: true },
          });
        return;
      }

      await tx
        .insert(systemSettings)
        .values({ id: 1, ...defaultSystemSettings(), seeded: true })
        .onConflictDoUpdate({
          target: systemSettings.id,
          set: { seeded: true },
        });

      const now = new Date();
      const isoNow = now.toISOString();
      const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600 * 1000).toISOString();
      const minsFromNow = (m: number) => new Date(now.getTime() + m * 60 * 1000).toISOString();
      const daysFromNow = (d: number) => new Date(now.getTime() + d * 86400 * 1000).toISOString().slice(0, 10);

      const seedSkus: SKURecord[] = [
        { id: 'sku-mizo-frambuesa', skuCode: 'MIZ-FRAM-30', brand: 'Mizo', name: 'Arroz Inflado Bañado', flavor: 'Chocolate & Frambuesa', weightGrams: 30, category: 'Colación dulce', stockFisico: 240, stockReservadoOnline: 8, stockEnFeria: 0, minStock: 40, unitCostCLP: 620, salePriceCLP: 1190, expiresAt: daysFromNow(145), active: true, updatedAt: isoNow },
        { id: 'sku-mizo-manjar', skuCode: 'MIZ-MANJ-30', brand: 'Mizo', name: 'Arroz Inflado Bañado', flavor: 'Chocolate Leche Manjar', weightGrams: 30, category: 'Colación dulce', stockFisico: 195, stockReservadoOnline: 6, stockEnFeria: 0, minStock: 40, unitCostCLP: 620, salePriceCLP: 1190, expiresAt: daysFromNow(130), active: true, updatedAt: isoNow },
        { id: 'sku-mizo-blanco', skuCode: 'MIZ-BLAN-100', brand: 'Mizo', name: 'Tableta Arroz Bañado', flavor: 'Choco Naranja', weightGrams: 100, category: 'Colación dulce', stockFisico: 160, stockReservadoOnline: 0, stockEnFeria: 0, minStock: 35, unitCostCLP: 1150, salePriceCLP: 2190, expiresAt: daysFromNow(115), active: true, updatedAt: isoNow },
        { id: 'sku-tika-nativa', skuCode: 'TIK-NATI-135', brand: 'Tika', name: 'Papas Nativas Chips', flavor: 'Sal de Mar Cahuil', weightGrams: 135, category: 'Snack salado', stockFisico: 180, stockReservadoOnline: 2, stockEnFeria: 0, minStock: 30, unitCostCLP: 1490, salePriceCLP: 2590, expiresAt: daysFromNow(180), active: true, updatedAt: isoNow },
        { id: 'sku-tika-camote', skuCode: 'TIK-CAMO-135', brand: 'Tika', name: 'Tortilla Chips Camote', flavor: 'Merkén Ahumado', weightGrams: 135, category: 'Snack salado', stockFisico: 142, stockReservadoOnline: 0, stockEnFeria: 0, minStock: 30, unitCostCLP: 1550, salePriceCLP: 2690, expiresAt: daysFromNow(160), active: true, updatedAt: isoNow },
        { id: 'sku-tika-stix', skuCode: 'TIK-STIX-90', brand: 'Tika', name: 'Veggie Stix', flavor: 'Betarraga & Quinoa', weightGrams: 90, category: 'Snack salado', stockFisico: 38, stockReservadoOnline: 0, stockEnFeria: 0, minStock: 40, unitCostCLP: 1290, salePriceCLP: 2290, expiresAt: daysFromNow(22), active: true, updatedAt: isoNow },
        { id: 'sku-underfive-cacao', skuCode: 'UND-CACA-45', brand: 'Underfive', name: 'Barra Proteica 15g', flavor: 'Cacao Avellana', weightGrams: 45, category: 'Proteico', stockFisico: 280, stockReservadoOnline: 4, stockEnFeria: 0, minStock: 50, unitCostCLP: 1180, salePriceCLP: 2190, expiresAt: daysFromNow(210), active: true, updatedAt: isoNow },
        { id: 'sku-underfive-peanut', skuCode: 'UND-PEAN-45', brand: 'Underfive', name: 'Barra Proteica 15g', flavor: 'Mantequilla de Maní', weightGrams: 45, category: 'Proteico', stockFisico: 265, stockReservadoOnline: 0, stockEnFeria: 0, minStock: 50, unitCostCLP: 1180, salePriceCLP: 2190, expiresAt: daysFromNow(200), active: true, updatedAt: isoNow },
        { id: 'sku-underfive-cookies', skuCode: 'UND-COOK-45', brand: 'Underfive', name: 'Barra Proteica 15g', flavor: 'Cookies & Cream', weightGrams: 45, category: 'Proteico', stockFisico: 210, stockReservadoOnline: 0, stockEnFeria: 0, minStock: 45, unitCostCLP: 1220, salePriceCLP: 2290, expiresAt: daysFromNow(190), active: true, updatedAt: isoNow },
        { id: 'sku-nutriza-mix', skuCode: 'NUT-MIXT-200', brand: 'Nutriza', name: 'Mix Frutos Secos', flavor: 'Almendra, Nuez & Cranberry', weightGrams: 200, category: 'Frutos secos', stockFisico: 145, stockReservadoOnline: 0, stockEnFeria: 0, minStock: 25, unitCostCLP: 2350, salePriceCLP: 3990, expiresAt: daysFromNow(25), active: true, updatedAt: isoNow },
        { id: 'sku-nutriza-granola', skuCode: 'NUT-GRAN-350', brand: 'Nutriza', name: 'Granola Proteica Sin Azúcar', flavor: 'Cacao & Coco Tostado', weightGrams: 350, category: 'Desayuno', stockFisico: 110, stockReservadoOnline: 0, stockEnFeria: 0, minStock: 20, unitCostCLP: 2790, salePriceCLP: 4690, expiresAt: daysFromNow(175), active: true, updatedAt: isoNow },
        { id: 'sku-wild-protein', skuCode: 'WLD-BITE-60', brand: 'Wild Foods', name: 'Protein Bites', flavor: 'Dark Chocolate & Almendra', weightGrams: 60, category: 'Proteico', stockFisico: 22, stockReservadoOnline: 0, stockEnFeria: 0, minStock: 30, unitCostCLP: 1380, salePriceCLP: 2490, expiresAt: daysFromNow(95), active: true, updatedAt: isoNow },
      ];

      await tx.insert(skus).values(seedSkus);

      await tx.insert(packs).values([
        {
          id: 'pack-mizo-tika-20',
          packCode: 'PK-MIZTIK-20',
          name: 'Pack 10 Mizo + 10 Tika (Sabores a Elección)',
          description: '10 unidades de Mizo (elige sabores) + 10 unidades de Tika (elige sabores) o surtido FEFO.',
          salePriceCLP: 34990,
          active: true,
          createdAt: hoursAgo(80),
        },
        {
          id: 'pack-mixto-naranja-6',
          packCode: 'PK-NARAN-10',
          name: 'Pack Mixto 6 Choco Naranja 100g + 4 Mizo 30g',
          description: 'Incluye 6 tabletas Mizo Choco Naranja 100g fijas + 4 Mizo 30g de sabor a elección.',
          salePriceCLP: 16990,
          active: true,
          createdAt: hoursAgo(75),
        },
        {
          id: 'pack-tiktok-viral',
          packCode: 'PK-TIKTOK-10',
          name: 'Pack Viral TikTok Live (Fijo 10 u.)',
          description: '4 Mizo Frambuesa 30g + 3 Mizo Manjar 30g + 2 Underfive Cacao 45g + 1 Tika Sal de Mar 135g',
          salePriceCLP: 14990,
          active: true,
          createdAt: hoursAgo(72),
        },
      ]);

      await tx.insert(packRules).values([
        {
          id: 'rule-mizo-tika-20',
          packId: 'pack-mizo-tika-20',
          ruleType: 'brand',
          skuId: null,
          label: '20 unidades entre Mizo y Tika',
          matchValue: 'Mizo + Tika',
          matchValues: ['Mizo', 'Tika'],
          allowedSkuIds: [],
          requiredQty: 20,
        },
        { id: 'rule-naranja-6', packId: 'pack-mixto-naranja-6', ruleType: 'sku', skuId: 'sku-mizo-blanco', label: 'Mizo Tableta Arroz Bañado · Choco Naranja 100g', matchValue: 'Mizo Tableta Arroz Bañado · Choco Naranja 100g', matchValues: [], allowedSkuIds: [], requiredQty: 6 },
        { id: 'rule-mizo-extra-4', packId: 'pack-mixto-naranja-6', ruleType: 'brand', skuId: null, label: 'Mizo a elección', matchValue: 'Mizo', matchValues: ['Mizo'], allowedSkuIds: [], requiredQty: 4 },
        { id: 'rule-tt-1', packId: 'pack-tiktok-viral', ruleType: 'sku', skuId: 'sku-mizo-frambuesa', label: '', matchValue: 'Mizo Chocolate & Frambuesa 30g', matchValues: [], allowedSkuIds: [], requiredQty: 4 },
        { id: 'rule-tt-2', packId: 'pack-tiktok-viral', ruleType: 'sku', skuId: 'sku-mizo-manjar', label: '', matchValue: 'Mizo Chocolate Leche Manjar 30g', matchValues: [], allowedSkuIds: [], requiredQty: 3 },
        { id: 'rule-tt-3', packId: 'pack-tiktok-viral', ruleType: 'sku', skuId: 'sku-underfive-cacao', label: '', matchValue: 'Underfive Cacao Avellana 45g', matchValues: [], allowedSkuIds: [], requiredQty: 2 },
        { id: 'rule-tt-4', packId: 'pack-tiktok-viral', ruleType: 'sku', skuId: 'sku-tika-nativa', label: '', matchValue: 'Tika Sal de Mar Cahuil 135g', matchValues: [], allowedSkuIds: [], requiredQty: 1 },
      ]);

      await tx.insert(orders).values([
        {
          id: 'ord-1001',
          orderNumber: 'MLV-2026-101',
          channel: 'whatsapp_bot',
          customerName: 'Camila Valdivia',
          customerPhone: '+56 9 8412 3390',
          shippingRegion: 'Valparaíso (Viña del Mar)',
          shippingAddress: 'Av. Libertad 1140, Depto 502',
          shippingCostCLP: 4990,
          discountCLP: 0,
          status: 'pendiente_pago',
          totalCLP: 34970,
          paymentProofRef: '',
          notes: 'Reserva generada por Bot WhatsApp tras Live',
          pickedLines: {},
          reservedUntil: minsFromNow(25),
          createdAt: hoursAgo(1),
          updatedAt: hoursAgo(1),
          items: [
            {
              id: 'oi-1',
              itemType: 'pack',
              packId: 'pack-tiktok-viral',
              itemName: 'Pack Viral TikTok Live (Fijo 10 u.)',
              quantity: 2,
              unitPriceCLP: 14990,
              autoFill: false,
              selections: [
                { id: 'sel-1', skuId: 'sku-mizo-frambuesa', skuCode: 'MIZ-FRAM-30', brand: 'Mizo', name: 'Arroz Inflado Bañado', flavor: 'Chocolate & Frambuesa', weightGrams: 30, quantity: 8, expiresAt: daysFromNow(145) },
                { id: 'sel-2', skuId: 'sku-mizo-manjar', skuCode: 'MIZ-MANJ-30', brand: 'Mizo', name: 'Arroz Inflado Bañado', flavor: 'Chocolate Leche Manjar', weightGrams: 30, quantity: 6, expiresAt: daysFromNow(130) },
                { id: 'sel-3', skuId: 'sku-underfive-cacao', skuCode: 'UND-CACA-45', brand: 'Underfive', name: 'Barra Proteica 15g', flavor: 'Cacao Avellana', weightGrams: 45, quantity: 4, expiresAt: daysFromNow(210) },
                { id: 'sel-4', skuId: 'sku-tika-nativa', skuCode: 'TIK-NATI-135', brand: 'Tika', name: 'Papas Nativas Chips', flavor: 'Sal de Mar Cahuil', weightGrams: 135, quantity: 2, expiresAt: daysFromNow(180) },
              ],
            },
          ],
          skuAllocations: [
            { skuId: 'sku-mizo-frambuesa', qty: 8, unitCostCLP: 620 },
            { skuId: 'sku-mizo-manjar', qty: 6, unitCostCLP: 620 },
            { skuId: 'sku-underfive-cacao', qty: 4, unitCostCLP: 1180 },
            { skuId: 'sku-tika-nativa', qty: 2, unitCostCLP: 1490 },
          ],
        },
        {
          id: 'ord-1003',
          orderNumber: 'MLV-2026-099',
          channel: 'instagram',
          customerName: 'Francisca Muñoz',
          customerPhone: '+56 9 6521 4401',
          shippingRegion: 'RM Santiago (Providencia)',
          shippingAddress: 'Av. Providencia 1980, Of 404',
          shippingCostCLP: 3990,
          discountCLP: 0,
          status: 'pagado',
          totalCLP: 38980,
          paymentProofRef: 'MP-9921041',
          notes: 'Pack elegible confirmado · Listo para armar caja y enviar por Blue Express',
          pickedLines: {},
          paidAt: hoursAgo(4),
          createdAt: hoursAgo(6),
          updatedAt: hoursAgo(4),
          items: [
            {
              id: 'oi-14',
              itemType: 'pack',
              packId: 'pack-mizo-tika-20',
              itemName: 'Pack 10 Mizo + 10 Tika (Sabores a Elección)',
              quantity: 1,
              unitPriceCLP: 34990,
              autoFill: false,
              selections: [
                { id: 'sel-101', ruleId: 'rule-mizo-10', skuId: 'sku-mizo-blanco', skuCode: 'MIZ-BLAN-100', brand: 'Mizo', name: 'Tableta Arroz Bañado', flavor: 'Choco Naranja', weightGrams: 100, quantity: 6, expiresAt: daysFromNow(115) },
                { id: 'sel-102', ruleId: 'rule-mizo-10', skuId: 'sku-mizo-frambuesa', skuCode: 'MIZ-FRAM-30', brand: 'Mizo', name: 'Arroz Inflado Bañado', flavor: 'Chocolate & Frambuesa', weightGrams: 30, quantity: 4, expiresAt: daysFromNow(145) },
                { id: 'sel-103', ruleId: 'rule-tika-10', skuId: 'sku-tika-nativa', skuCode: 'TIK-NATI-135', brand: 'Tika', name: 'Papas Nativas Chips', flavor: 'Sal de Mar Cahuil', weightGrams: 135, quantity: 5, expiresAt: daysFromNow(180) },
                { id: 'sel-104', ruleId: 'rule-tika-10', skuId: 'sku-tika-camote', skuCode: 'TIK-CAMO-135', brand: 'Tika', name: 'Tortilla Chips Camote', flavor: 'Merkén Ahumado', weightGrams: 135, quantity: 5, expiresAt: daysFromNow(160) },
              ],
            },
          ],
          skuAllocations: [
            { skuId: 'sku-mizo-blanco', qty: 6, unitCostCLP: 1150 },
            { skuId: 'sku-mizo-frambuesa', qty: 4, unitCostCLP: 620 },
            { skuId: 'sku-tika-nativa', qty: 5, unitCostCLP: 1490 },
            { skuId: 'sku-tika-camote', qty: 5, unitCostCLP: 1550 },
          ],
        },
        {
          id: 'ord-1004',
          orderNumber: 'MLV-2026-098',
          channel: 'whatsapp_bot',
          customerName: 'Sebastián Araya',
          customerPhone: '+56 9 9102 5533',
          shippingRegion: 'Los Lagos (Puerto Varas)',
          shippingAddress: 'San José 415, Puerto Varas',
          shippingCostCLP: 5990,
          discountCLP: 0,
          status: 'despachado',
          totalCLP: 35970,
          paymentProofRef: 'TRANSF-BC-5510',
          notes: 'Enviado por Chilexpress OT #8823140',
          pickedLines: {},
          paidAt: hoursAgo(28),
          dispatchedAt: hoursAgo(20),
          createdAt: hoursAgo(30),
          updatedAt: hoursAgo(20),
          items: [
            {
              id: 'oi-16',
              itemType: 'pack',
              packId: 'pack-tiktok-viral',
              itemName: 'Pack Viral TikTok Live (Fijo 10 u.)',
              quantity: 2,
              unitPriceCLP: 14990,
              autoFill: false,
              selections: [
                { id: 'sel-201', skuId: 'sku-mizo-frambuesa', skuCode: 'MIZ-FRAM-30', brand: 'Mizo', name: 'Arroz Inflado Bañado', flavor: 'Chocolate & Frambuesa', weightGrams: 30, quantity: 8, expiresAt: daysFromNow(145) },
                { id: 'sel-202', skuId: 'sku-mizo-manjar', skuCode: 'MIZ-MANJ-30', brand: 'Mizo', name: 'Arroz Inflado Bañado', flavor: 'Chocolate Leche Manjar', weightGrams: 30, quantity: 6, expiresAt: daysFromNow(130) },
                { id: 'sel-203', skuId: 'sku-underfive-cacao', skuCode: 'UND-CACA-45', brand: 'Underfive', name: 'Barra Proteica 15g', flavor: 'Cacao Avellana', weightGrams: 45, quantity: 4, expiresAt: daysFromNow(210) },
                { id: 'sel-204', skuId: 'sku-tika-nativa', skuCode: 'TIK-NATI-135', brand: 'Tika', name: 'Papas Nativas Chips', flavor: 'Sal de Mar Cahuil', weightGrams: 135, quantity: 2, expiresAt: daysFromNow(180) },
              ],
            },
          ],
          skuAllocations: [
            { skuId: 'sku-mizo-frambuesa', qty: 8, unitCostCLP: 620 },
            { skuId: 'sku-mizo-manjar', qty: 6, unitCostCLP: 620 },
            { skuId: 'sku-underfive-cacao', qty: 4, unitCostCLP: 1180 },
            { skuId: 'sku-tika-nativa', qty: 2, unitCostCLP: 1490 },
          ],
        },
      ]);

      const lastSunday = new Date(now.getTime() - 4 * 86400 * 1000);
      await tx.insert(feriaSessions).values({
        id: 'feria-colina-prev',
        location: 'Feria Libre Colina (Domingo)',
        sessionDate: lastSunday.toISOString().slice(0, 10),
        status: 'cerrada',
        openedBy: 'Administradora Melivilu',
        closedBy: 'Administradora Melivilu',
        estimatedRevenueCLP: 367390,
        notes: 'Excelente rotación de barras Underfive y Mizo Frambuesa antes de las 13:00.',
        openedAt: new Date(lastSunday.getTime()).toISOString(),
        closedAt: new Date(lastSunday.getTime() + 7 * 3600 * 1000).toISOString(),
        items: [
          { skuId: 'sku-mizo-frambuesa', skuCode: 'MIZ-FRAM-30', brand: 'Mizo', name: 'Arroz Inflado Bañado', flavor: 'Chocolate & Frambuesa', weightGrams: 30, loadedQty: 80, leftoverQty: 11, soldQty: 69, unitCostCLP: 620, unitPriceCLP: 1190 },
          { skuId: 'sku-underfive-cacao', skuCode: 'UND-CACA-45', brand: 'Underfive', name: 'Barra Proteica 15g', flavor: 'Cacao Avellana', weightGrams: 45, loadedQty: 70, leftoverQty: 9, soldQty: 61, unitCostCLP: 1180, unitPriceCLP: 2190 },
          { skuId: 'sku-tika-nativa', skuCode: 'TIK-NATI-135', brand: 'Tika', name: 'Papas Nativas Chips', flavor: 'Sal de Mar Cahuil', weightGrams: 135, loadedQty: 45, leftoverQty: 8, soldQty: 37, unitCostCLP: 1490, unitPriceCLP: 2590 },
          { skuId: 'sku-nutriza-mix', skuCode: 'NUT-MIXT-200', brand: 'Nutriza', name: 'Mix Frutos Secos', flavor: 'Almendra, Nuez & Cranberry', weightGrams: 200, loadedQty: 20, leftoverQty: 6, soldQty: 14, unitCostCLP: 2350, unitPriceCLP: 3990 },
        ],
      });

      await tx.insert(stockMovements).values({
        id: 'mov-seed-1',
        skuId: 'sku-mizo-frambuesa',
        skuName: 'Mizo Arroz Inflado Bañado (Chocolate & Frambuesa 30g)',
        movementType: 'online_reserve',
        deltaFisico: 0,
        deltaOnline: 8,
        deltaFeria: 0,
        referenceId: 'ord-1001',
        actorEmail: 'sistema@melivilu.cl',
        note: 'Reserva de ejemplo inicial MLV-2026-101',
        createdAt: hoursAgo(1),
      });
    });
  } catch (error) {
    console.error('Database seed failed:', error);
    throw new Error('No se pudo inicializar la base de datos.', { cause: error });
  }
}

const SETTINGS_CACHE_TTL_MS = 30_000;
let cachedSettings: { value: SystemSettings; expiresAtMs: number } | null = null;

export async function getSettings(): Promise<SystemSettings> {
  if (cachedSettings && cachedSettings.expiresAtMs > Date.now()) {
    return cachedSettings.value;
  }
  await ensureDatabaseSeeded();
  try {
    const [row] = await db.select().from(systemSettings).where(eq(systemSettings.id, 1));
    const value: SystemSettings = row
      ? {
          reserveExpirationMinutes: row.reserveExpirationMinutes,
          globalMinStockThreshold: row.globalMinStockThreshold,
          expirationAlertDays: row.expirationAlertDays,
          targetMarginPct: row.targetMarginPct,
          defaultShippingCostCLP: row.defaultShippingCostCLP,
          sessionDurationHours: row.sessionDurationHours,
        }
      : defaultSystemSettings();
    cachedSettings = { value, expiresAtMs: Date.now() + SETTINGS_CACHE_TTL_MS };
    return value;
  } catch (error) {
    console.error('Database query failed (getSettings):', error);
    throw new Error('No se pudieron cargar los parámetros del sistema.', { cause: error });
  }
}

export async function updateSettings(patch: Partial<SystemSettings>): Promise<SystemSettings> {
  await ensureDatabaseSeeded();
  try {
    const updated = await db.transaction(async (tx) => {
      const [cur] = await tx.select().from(systemSettings).where(eq(systemSettings.id, 1)).for('update');
      const next = {
        reserveExpirationMinutes:
          typeof patch.reserveExpirationMinutes === 'number' && Number.isFinite(patch.reserveExpirationMinutes)
            ? Math.max(5, Math.min(1440, Math.round(patch.reserveExpirationMinutes)))
            : cur?.reserveExpirationMinutes ?? 30,
        globalMinStockThreshold:
          typeof patch.globalMinStockThreshold === 'number' && Number.isFinite(patch.globalMinStockThreshold)
            ? Math.max(0, Math.round(patch.globalMinStockThreshold))
            : cur?.globalMinStockThreshold ?? 25,
        expirationAlertDays:
          typeof patch.expirationAlertDays === 'number' && Number.isFinite(patch.expirationAlertDays)
            ? Math.max(1, Math.min(365, Math.round(patch.expirationAlertDays)))
            : cur?.expirationAlertDays ?? 30,
        targetMarginPct:
          typeof patch.targetMarginPct === 'number' && Number.isFinite(patch.targetMarginPct)
            ? Math.max(0, Math.min(95, Number(patch.targetMarginPct.toFixed(1))))
            : cur?.targetMarginPct ?? 42,
        defaultShippingCostCLP:
          typeof patch.defaultShippingCostCLP === 'number' && Number.isFinite(patch.defaultShippingCostCLP)
            ? Math.max(0, Math.round(patch.defaultShippingCostCLP))
            : cur?.defaultShippingCostCLP ?? 4990,
        sessionDurationHours:
          typeof patch.sessionDurationHours === 'number' && Number.isFinite(patch.sessionDurationHours)
            ? Math.max(1, Math.min(168, Math.round(patch.sessionDurationHours)))
            : cur?.sessionDurationHours ?? 12,
        updatedAt: new Date(),
      };

      await tx
        .insert(systemSettings)
        .values({ id: 1, ...next, seeded: true })
        .onConflictDoUpdate({
          target: systemSettings.id,
          set: next,
        });

      return {
        reserveExpirationMinutes: next.reserveExpirationMinutes,
        globalMinStockThreshold: next.globalMinStockThreshold,
        expirationAlertDays: next.expirationAlertDays,
        targetMarginPct: next.targetMarginPct,
        defaultShippingCostCLP: next.defaultShippingCostCLP,
        sessionDurationHours: next.sessionDurationHours,
      };
    });
    cachedSettings = { value: updated, expiresAtMs: Date.now() + SETTINGS_CACHE_TTL_MS };
    return updated;
  } catch (error) {
    console.error('Database mutation failed (updateSettings):', error);
    throw new Error('No se pudieron guardar los parámetros.', { cause: error });
  }
}

export async function listActiveSKUs(): Promise<SKUView[]> {
  await ensureDatabaseSeeded();
  try {
    const rows = await db
      .select()
      .from(skus)
      .where(eq(skus.active, true))
      .orderBy(asc(skus.brand), asc(skus.name), asc(skus.flavor));
    return rows.map(toSKUView);
  } catch (error) {
    console.error('Database query failed (listActiveSKUs):', error);
    throw new Error('No se pudo cargar el inventario.', { cause: error });
  }
}

export async function createSKU(body: Partial<SKURecord>, actorEmail = ''): Promise<SKUView> {
  await ensureDatabaseSeeded();
  if (!body.skuCode?.trim() || !body.brand?.trim() || !body.name?.trim()) {
    throw new DomainError('Código SKU, marca y nombre son obligatorios.', 400);
  }

  try {
    return await db.transaction(async (tx) => {
      const cleanCode = body.skuCode!.trim().toUpperCase();
      const existing = await tx
        .select({ skuCode: skus.skuCode })
        .from(skus)
        .where(eq(skus.active, true));
      if (existing.some((s) => s.skuCode.toLowerCase() === cleanCode.toLowerCase())) {
        throw new DomainError('Ya existe un SKU activo con ese código.', 409);
      }

      const now = new Date().toISOString();
      const sku: SKURecord = {
        id: `sku-${crypto.randomUUID().slice(0, 8)}`,
        skuCode: cleanCode,
        brand: body.brand!.trim(),
        name: body.name!.trim(),
        flavor: body.flavor?.trim() || 'Original',
        weightGrams: Math.max(1, Math.round(Number(body.weightGrams) || 30)),
        category: body.category?.trim() || 'Snack saludable',
        stockFisico: Math.max(0, Math.round(Number(body.stockFisico) || 0)),
        stockReservadoOnline: 0,
        stockEnFeria: 0,
        minStock: Math.max(0, Math.round(Number(body.minStock) || 0)),
        unitCostCLP: Math.max(0, Math.round(Number(body.unitCostCLP) || 0)),
        salePriceCLP: Math.max(100, Math.round(Number(body.salePriceCLP) || 1000)),
        expiresAt: body.expiresAt || new Date(Date.now() + 120 * 86400 * 1000).toISOString().slice(0, 10),
        active: true,
        updatedAt: now,
      };

      await tx.insert(skus).values(sku);

      if (sku.stockFisico > 0) {
        await tx.insert(stockMovements).values({
          id: `mov-${crypto.randomUUID().slice(0, 8)}`,
          skuId: sku.id,
          skuName: `${sku.brand} ${sku.name} (${sku.flavor} ${sku.weightGrams}g)`,
          movementType: 'restock',
          deltaFisico: sku.stockFisico,
          deltaOnline: 0,
          deltaFeria: 0,
          actorEmail,
          note: 'Ingreso inicial de SKU',
          createdAt: now,
        });
      }

      return toSKUView(sku);
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database mutation failed (createSKU):', error);
    throw new Error('No se pudo crear el SKU.', { cause: error });
  }
}

export type BulkSKUImportMode = 'upsert_add' | 'upsert_replace' | 'create_only';

export interface BulkSKUImportRow {
  rowNumber?: number;
  skuCode: string;
  brand: string;
  name: string;
  flavor?: string;
  weightGrams?: number;
  category?: string;
  stockFisico?: number;
  minStock?: number;
  unitCostCLP?: number;
  salePriceCLP?: number;
  expiresAt?: string;
}

export interface BulkSKUImportResult {
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  totalUnitsDelta: number;
  skus: SKUView[];
}

function sanitizeSpreadsheetText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  let text = String(raw).trim();
  // Strip spreadsheet formula-injection prefixes and control characters
  text = text.replace(/[\r\n\t]+/g, ' ').replace(/^[=+\-@]+/, '').trim();
  if (text.length > maxLen) text = text.slice(0, maxLen).trim();
  return text;
}

function isValidIsoDateYMD(val: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(val)) return false;
  const [y, m, d] = val.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function planBulkSKUImport(input: {
  existingActiveSkus: SKURecord[];
  rows: BulkSKUImportRow[];
  mode: BulkSKUImportMode;
  actorEmail: string;
  fileName?: string;
  nowIso?: string;
}): {
  inserts: SKURecord[];
  updates: Array<{ id: string; nextRecord: SKURecord; deltaFisico: number }>;
  movements: Array<typeof stockMovements.$inferInsert>;
  skippedCount: number;
  totalUnitsDelta: number;
} {
  if (!Array.isArray(input.rows) || input.rows.length === 0) {
    throw new DomainError('Debes incluir al menos una fila válida para importar.', 400);
  }
  if (input.rows.length > 500) {
    throw new DomainError('La carga masiva admite un máximo de 500 filas por archivo.', 400);
  }
  if (!['upsert_add', 'upsert_replace', 'create_only'].includes(input.mode)) {
    throw new DomainError('Modo de importación inválido.', 400);
  }

  const now = input.nowIso || new Date().toISOString();
  const defaultExpires = new Date(Date.now() + 120 * 86400 * 1000).toISOString().slice(0, 10);
  const cleanFileName = sanitizeSpreadsheetText(input.fileName || 'archivo.xlsx', 80) || 'archivo.xlsx';

  const existingByCode = new Map<string, SKURecord>();
  for (const s of input.existingActiveSkus) {
    if (s.active) {
      existingByCode.set(s.skuCode.trim().toUpperCase(), s);
    }
  }

  const seenBatchCodes = new Set<string>();
  const inserts: SKURecord[] = [];
  const updates: Array<{ id: string; nextRecord: SKURecord; deltaFisico: number }> = [];
  const movements: Array<typeof stockMovements.$inferInsert> = [];
  let skippedCount = 0;
  let totalUnitsDelta = 0;

  for (let i = 0; i < input.rows.length; i++) {
    const raw = input.rows[i];
    const rowLabel = raw.rowNumber ? `Fila ${raw.rowNumber}` : `Fila ${i + 1}`;
    const cleanCode = sanitizeSpreadsheetText(raw.skuCode, 48).toUpperCase().replace(/\s+/g, '-');
    const brand = sanitizeSpreadsheetText(raw.brand, 80);
    const name = sanitizeSpreadsheetText(raw.name, 120);
    const flavor = sanitizeSpreadsheetText(raw.flavor ?? 'Original', 80) || 'Original';
    const category = sanitizeSpreadsheetText(raw.category ?? 'Snack saludable', 80) || 'Snack saludable';

    if (!cleanCode || !brand || !name) {
      throw new DomainError(`${rowLabel}: Código SKU, marca y producto son obligatorios.`, 400);
    }
    if (seenBatchCodes.has(cleanCode)) {
      throw new DomainError(`${rowLabel}: El código SKU "${cleanCode}" está duplicado dentro del archivo.`, 400);
    }
    seenBatchCodes.add(cleanCode);

    const weightGrams = Math.round(Number(raw.weightGrams ?? 30));
    const importedStock = Math.round(Number(raw.stockFisico ?? 0));
    const minStock = Math.round(Number(raw.minStock ?? 10));
    const unitCostCLP = Math.round(Number(raw.unitCostCLP ?? 0));
    const salePriceCLP = Math.round(Number(raw.salePriceCLP ?? 0));
    const expiresAt = typeof raw.expiresAt === 'string' && raw.expiresAt.trim()
      ? raw.expiresAt.trim().slice(0, 10)
      : defaultExpires;

    if (!Number.isFinite(weightGrams) || weightGrams < 1 || weightGrams > 100000) {
      throw new DomainError(`${rowLabel} (${cleanCode}): Gramaje inválido.`, 400);
    }
    if (!Number.isFinite(importedStock) || importedStock < 0 || importedStock > 1000000) {
      throw new DomainError(`${rowLabel} (${cleanCode}): Stock inválido.`, 400);
    }
    if (!Number.isFinite(minStock) || minStock < 0 || minStock > 100000) {
      throw new DomainError(`${rowLabel} (${cleanCode}): Stock mínimo inválido.`, 400);
    }
    if (!Number.isFinite(unitCostCLP) || unitCostCLP < 0 || unitCostCLP > 10000000) {
      throw new DomainError(`${rowLabel} (${cleanCode}): Costo unitario CLP inválido.`, 400);
    }
    if (!Number.isFinite(salePriceCLP) || salePriceCLP < 100 || salePriceCLP > 10000000) {
      throw new DomainError(`${rowLabel} (${cleanCode}): Precio de venta debe ser mayor o igual a $100.`, 400);
    }
    if (!isValidIsoDateYMD(expiresAt)) {
      throw new DomainError(`${rowLabel} (${cleanCode}): Fecha de vencimiento inválida (${expiresAt}).`, 400);
    }

    const existing = existingByCode.get(cleanCode);
    if (existing) {
      if (input.mode === 'create_only') {
        skippedCount += 1;
        continue;
      }

      const nextFisico =
        input.mode === 'upsert_add'
          ? existing.stockFisico + importedStock
          : importedStock;
      const lockedQty = existing.stockReservadoOnline + existing.stockEnFeria;
      if (nextFisico < lockedQty) {
        throw new DomainError(
          `${rowLabel} (${cleanCode}): El nuevo stock (${nextFisico}) es menor al reservado online + feria (${lockedQty}).`,
          409
        );
      }

      const deltaFisico = nextFisico - existing.stockFisico;
      const nextRecord: SKURecord = {
        ...existing,
        brand,
        name,
        flavor,
        weightGrams,
        category,
        stockFisico: nextFisico,
        minStock,
        unitCostCLP,
        salePriceCLP,
        expiresAt,
        updatedAt: now,
      };
      updates.push({ id: existing.id, nextRecord, deltaFisico });

      if (deltaFisico !== 0) {
        totalUnitsDelta += deltaFisico;
        movements.push({
          id: `mov-${crypto.randomUUID().slice(0, 8)}`,
          skuId: existing.id,
          skuName: `${nextRecord.brand} ${nextRecord.name} (${nextRecord.flavor} ${nextRecord.weightGrams}g)`,
          movementType: deltaFisico > 0 ? 'restock' : 'merma',
          deltaFisico,
          deltaOnline: 0,
          deltaFeria: 0,
          actorEmail: input.actorEmail,
          note:
            input.mode === 'upsert_add'
              ? `Importación Excel (${cleanFileName}): +${deltaFisico} u.`
              : `Ajuste Excel (${cleanFileName})`,
          createdAt: now,
        });
      }
      continue;
    }

    const newSku: SKURecord = {
      id: `sku-${crypto.randomUUID().slice(0, 8)}`,
      skuCode: cleanCode,
      brand,
      name,
      flavor,
      weightGrams,
      category,
      stockFisico: importedStock,
      stockReservadoOnline: 0,
      stockEnFeria: 0,
      minStock,
      unitCostCLP,
      salePriceCLP,
      expiresAt,
      active: true,
      updatedAt: now,
    };
    inserts.push(newSku);

    if (importedStock > 0) {
      totalUnitsDelta += importedStock;
      movements.push({
        id: `mov-${crypto.randomUUID().slice(0, 8)}`,
        skuId: newSku.id,
        skuName: `${newSku.brand} ${newSku.name} (${newSku.flavor} ${newSku.weightGrams}g)`,
        movementType: 'restock',
        deltaFisico: importedStock,
        deltaOnline: 0,
        deltaFeria: 0,
        actorEmail: input.actorEmail,
        note: `Alta por Excel (${cleanFileName})`,
        createdAt: now,
      });
    }
  }

  return {
    inserts,
    updates,
    movements,
    skippedCount,
    totalUnitsDelta,
  };
}

export async function importSKUsBulk(
  input: {
    mode: BulkSKUImportMode;
    rows: BulkSKUImportRow[];
    fileName?: string;
  },
  actorEmail = ''
): Promise<BulkSKUImportResult> {
  await ensureDatabaseSeeded();
  try {
    return await db.transaction(async (tx) => {
      const existingActive = await tx
        .select()
        .from(skus)
        .where(eq(skus.active, true))
        .for('update');

      const plan = planBulkSKUImport({
        existingActiveSkus: existingActive,
        rows: input.rows,
        mode: input.mode,
        actorEmail,
        fileName: input.fileName,
      });

      if (plan.inserts.length > 0) {
        await tx.insert(skus).values(plan.inserts);
      }

      for (const upd of plan.updates) {
        await tx
          .update(skus)
          .set({
            brand: upd.nextRecord.brand,
            name: upd.nextRecord.name,
            flavor: upd.nextRecord.flavor,
            weightGrams: upd.nextRecord.weightGrams,
            category: upd.nextRecord.category,
            stockFisico: upd.nextRecord.stockFisico,
            minStock: upd.nextRecord.minStock,
            unitCostCLP: upd.nextRecord.unitCostCLP,
            salePriceCLP: upd.nextRecord.salePriceCLP,
            expiresAt: upd.nextRecord.expiresAt,
            updatedAt: upd.nextRecord.updatedAt,
          })
          .where(eq(skus.id, upd.id));
      }

      if (plan.movements.length > 0) {
        await tx.insert(stockMovements).values(plan.movements);
      }

      const affectedViews: SKUView[] = [
        ...plan.inserts.map(toSKUView),
        ...plan.updates.map((u) => toSKUView(u.nextRecord)),
      ];

      return {
        createdCount: plan.inserts.length,
        updatedCount: plan.updates.length,
        skippedCount: plan.skippedCount,
        totalUnitsDelta: plan.totalUnitsDelta,
        skus: affectedViews,
      };
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database mutation failed (importSKUsBulk):', error);
    throw new Error('No se pudo completar la importación desde Excel.', { cause: error });
  }
}

export async function updateSKU(id: string, body: Partial<SKURecord>, actorEmail = ''): Promise<SKUView> {
  await ensureDatabaseSeeded();
  try {
    return await db.transaction(async (tx) => {
      const [sku] = await tx.select().from(skus).where(eq(skus.id, id)).for('update');
      if (!sku || !sku.active) throw new DomainError('SKU no encontrado.', 404);

      const now = new Date().toISOString();
      const nextFisico =
        typeof body.stockFisico === 'number' && Number.isInteger(body.stockFisico)
          ? body.stockFisico
          : sku.stockFisico;

      if (nextFisico < sku.stockReservadoOnline + sku.stockEnFeria) {
        throw new DomainError(
          `El stock físico (${nextFisico}) no puede ser menor al stock bloqueado online + feria (${sku.stockReservadoOnline + sku.stockEnFeria}).`,
          409
        );
      }

      const deltaFisico = nextFisico - sku.stockFisico;
      const updatedValues = {
        brand: body.brand?.trim() || sku.brand,
        name: body.name?.trim() || sku.name,
        flavor: body.flavor?.trim() || sku.flavor,
        category: body.category?.trim() || sku.category,
        weightGrams:
          typeof body.weightGrams === 'number' && body.weightGrams > 0
            ? Math.round(body.weightGrams)
            : sku.weightGrams,
        stockFisico: nextFisico,
        minStock:
          typeof body.minStock === 'number' && body.minStock >= 0
            ? Math.round(body.minStock)
            : sku.minStock,
        unitCostCLP:
          typeof body.unitCostCLP === 'number' && body.unitCostCLP >= 0
            ? Math.round(body.unitCostCLP)
            : sku.unitCostCLP,
        salePriceCLP:
          typeof body.salePriceCLP === 'number' && body.salePriceCLP > 0
            ? Math.round(body.salePriceCLP)
            : sku.salePriceCLP,
        expiresAt: body.expiresAt || sku.expiresAt,
        updatedAt: now,
      };

      const [updated] = await tx
        .update(skus)
        .set(updatedValues)
        .where(eq(skus.id, id))
        .returning();

      if (deltaFisico !== 0) {
        await tx.insert(stockMovements).values({
          id: `mov-${crypto.randomUUID().slice(0, 8)}`,
          skuId: updated.id,
          skuName: `${updated.brand} ${updated.name} (${updated.flavor} ${updated.weightGrams}g)`,
          movementType: deltaFisico > 0 ? 'restock' : 'merma',
          deltaFisico,
          deltaOnline: 0,
          deltaFeria: 0,
          actorEmail,
          note: 'Actualización manual en ficha de producto',
          createdAt: now,
        });
      }

      return toSKUView(updated);
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database mutation failed (updateSKU):', error);
    throw new Error('No se pudo actualizar el SKU.', { cause: error });
  }
}

export async function archiveSKU(id: string, force = false): Promise<void> {
  await ensureDatabaseSeeded();
  try {
    await db.transaction(async (tx) => {
      const [sku] = await tx.select().from(skus).where(eq(skus.id, id)).for('update');
      if (!sku || !sku.active) throw new DomainError('SKU no encontrado.', 404);

      const pendingOrders = await tx
        .select()
        .from(orders)
        .where(eq(orders.status, 'pendiente_pago'));
      const activeFerias = await tx
        .select()
        .from(feriaSessions)
        .where(eq(feriaSessions.status, 'abierta'));

      let realOnlineReserved = 0;
      for (const o of pendingOrders) {
        for (const a of o.skuAllocations) {
          if (a.skuId === id) realOnlineReserved += a.qty;
        }
      }

      let realFeriaLoaded = 0;
      for (const f of activeFerias) {
        for (const it of f.items) {
          if (it.skuId === id) realFeriaLoaded += it.loadedQty;
        }
      }

      if ((realOnlineReserved > 0 || realFeriaLoaded > 0) && !force) {
        const reasons: string[] = [];
        if (realOnlineReserved > 0) reasons.push(`${realOnlineReserved} u. en pedidos pendientes`);
        if (realFeriaLoaded > 0) reasons.push(`${realFeriaLoaded} u. en feria abierta`);
        throw new DomainError(
          `Este SKU tiene ${reasons.join(' y ')}. Puedes cancelar el pedido/feria o confirmar eliminación forzada.`,
          409
        );
      }

      const now = new Date().toISOString();

      // Si se fuerza eliminación, cancelamos órdenes pendiente_pago que contenían este SKU y liberamos sus demás reservas
      if (force && realOnlineReserved > 0) {
        for (const o of pendingOrders) {
          if (!o.skuAllocations.some((a) => a.skuId === id)) continue;
          for (const alloc of o.skuAllocations) {
            if (alloc.skuId === id) continue;
            const [otherSku] = await tx.select().from(skus).where(eq(skus.id, alloc.skuId)).for('update');
            if (otherSku) {
              await tx
                .update(skus)
                .set({
                  stockReservadoOnline: Math.max(0, otherSku.stockReservadoOnline - alloc.qty),
                  updatedAt: now,
                })
                .where(eq(skus.id, otherSku.id));
            }
          }
          await tx
            .update(orders)
            .set({
              status: 'cancelado',
              notes: o.notes ? `${o.notes} · Cancelado al eliminar SKU` : 'Cancelado al eliminar SKU',
              updatedAt: now,
            })
            .where(eq(orders.id, o.id));
        }
      }

      // Quitar o depurar reglas de packs que dependían de este SKU específico; si un pack queda sin reglas, desactivarlo
      const impactedPackIds = new Set<string>();
      const allRuleRows = await tx.select().from(packRules);
      for (const r of allRuleRows) {
        if (r.skuId === id) {
          impactedPackIds.add(r.packId);
          await tx.delete(packRules).where(eq(packRules.id, r.id));
        } else if (Array.isArray(r.allowedSkuIds) && r.allowedSkuIds.includes(id)) {
          impactedPackIds.add(r.packId);
          const nextAllowed = r.allowedSkuIds.filter((s) => s !== id);
          if (nextAllowed.length === 0) {
            await tx.delete(packRules).where(eq(packRules.id, r.id));
          } else {
            await tx.update(packRules).set({ allowedSkuIds: nextAllowed }).where(eq(packRules.id, r.id));
          }
        }
      }
      for (const packId of impactedPackIds) {
        const remaining = await tx.select().from(packRules).where(eq(packRules.packId, packId));
        if (remaining.length === 0) {
          await tx.update(packs).set({ active: false }).where(eq(packs.id, packId));
        }
      }

      await tx
        .update(skus)
        .set({
          active: false,
          stockReservadoOnline: 0,
          stockEnFeria: force ? 0 : realFeriaLoaded,
          updatedAt: now,
        })
        .where(eq(skus.id, id));
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database mutation failed (archiveSKU):', error);
    throw new Error('No se pudo eliminar el SKU.', { cause: error });
  }
}

export async function adjustSKUStock(
  id: string,
  delta: number,
  reason: string,
  actorEmail = ''
): Promise<SKUView> {
  await ensureDatabaseSeeded();
  if (!Number.isInteger(delta) || delta === 0) {
    throw new DomainError('El ajuste debe ser un entero distinto de 0.', 400);
  }

  try {
    return await db.transaction(async (tx) => {
      const [sku] = await tx.select().from(skus).where(eq(skus.id, id)).for('update');
      if (!sku || !sku.active) throw new DomainError('SKU no encontrado.', 404);

      const nextFisico = sku.stockFisico + delta;
      if (nextFisico < sku.stockReservadoOnline + sku.stockEnFeria) {
        throw new DomainError(
          'No puedes reducir el stock físico por debajo del stock reservado online + feria.',
          409
        );
      }

      const now = new Date().toISOString();
      const [updated] = await tx
        .update(skus)
        .set({ stockFisico: nextFisico, updatedAt: now })
        .where(eq(skus.id, id))
        .returning();

      await tx.insert(stockMovements).values({
        id: `mov-${crypto.randomUUID().slice(0, 8)}`,
        skuId: sku.id,
        skuName: `${sku.brand} ${sku.name} (${sku.flavor} ${sku.weightGrams}g)`,
        movementType: delta > 0 ? 'restock' : 'merma',
        deltaFisico: delta,
        deltaOnline: 0,
        deltaFeria: 0,
        actorEmail,
        note: reason.trim() || (delta > 0 ? 'Reposición bodega' : 'Ajuste / merma'),
        createdAt: now,
      });

      return toSKUView(updated);
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database mutation failed (adjustSKUStock):', error);
    throw new Error('No se pudo ajustar el stock.', { cause: error });
  }
}

async function fetchPacksWithRules(includeInactive: boolean): Promise<PackRecord[]> {
  const packRows = includeInactive
    ? await db.select().from(packs).orderBy(desc(packs.createdAt))
    : await db.select().from(packs).where(eq(packs.active, true)).orderBy(desc(packs.createdAt));

  if (packRows.length === 0) return [];
  const ruleRows = await db
    .select()
    .from(packRules)
    .where(
      inArray(
        packRules.packId,
        packRows.map((p) => p.id)
      )
    );

  const rulesByPack = new Map<string, PackRuleRecord[]>();
  for (const r of ruleRows) {
    const arr = rulesByPack.get(r.packId) || [];
    arr.push(mapPackRuleRow(r));
    rulesByPack.set(r.packId, arr);
  }

  return packRows.map((p) => ({
    id: p.id,
    packCode: p.packCode,
    name: p.name,
    description: p.description,
    salePriceCLP: p.salePriceCLP,
    active: p.active,
    createdAt: p.createdAt,
    rules: rulesByPack.get(p.id) || [],
  }));
}

export async function listPackViews(includeInactive: boolean): Promise<PackView[]> {
  await ensureDatabaseSeeded();
  try {
    const [packList, skuRows] = await Promise.all([
      fetchPacksWithRules(includeInactive),
      db.select().from(skus).where(eq(skus.active, true)),
    ]);
    return packList.map((p) => toPackView(p, skuRows));
  } catch (error) {
    console.error('Database query failed (listPackViews):', error);
    throw new Error('No se pudieron cargar los packs.', { cause: error });
  }
}

export interface PackRuleInput {
  id?: string;
  ruleType: PackRuleType;
  skuId?: string;
  label?: string;
  matchValue?: string;
  matchValues?: string[];
  allowedSkuIds?: string[];
  requiredQty: number;
}

function normalizePackRuleInputs(
  rawRules: PackRuleInput[],
  activeSkus: SKURecord[],
  preserveIds = false
): PackRuleRecord[] {
  const activeSkuSet = new Set(activeSkus.map((s) => s.id));
  return rawRules.map((r) => {
    const requiredQty = Math.round(Number(r.requiredQty));
    if (!Number.isInteger(requiredQty) || requiredQty <= 0) {
      throw new DomainError('Cada grupo/regla debe tener una cantidad requerida entera mayor a 0.', 400);
    }
    const id = preserveIds && r.id ? r.id : `rule-${crypto.randomUUID().slice(0, 8)}`;

    if (r.ruleType === 'sku') {
      const sku = activeSkus.find((s) => s.id === r.skuId);
      if (!sku) throw new DomainError('Uno de los SKUs específicos seleccionados no existe.', 400);
      const skuDesc = `${sku.brand} ${sku.name} · ${sku.flavor} ${sku.weightGrams}g`;
      return {
        id,
        ruleType: 'sku',
        skuId: sku.id,
        label: r.label?.trim() || skuDesc,
        matchValue: skuDesc,
        matchValues: [],
        allowedSkuIds: [],
        requiredQty,
      };
    }

    if (r.ruleType === 'custom') {
      const allowedSkuIds = Array.from(
        new Set((r.allowedSkuIds || []).filter((sid) => activeSkuSet.has(sid)))
      );
      if (allowedSkuIds.length === 0) {
        throw new DomainError(
          'Un grupo de selección manual debe incluir al menos un producto válido.',
          400
        );
      }
      const label = r.label?.trim() || `Selección personalizada (${allowedSkuIds.length} productos)`;
      return {
        id,
        ruleType: 'custom',
        label,
        matchValue: `${allowedSkuIds.length} SKUs habilitados`,
        matchValues: [],
        allowedSkuIds,
        requiredQty,
      };
    }

    if (r.ruleType !== 'brand' && r.ruleType !== 'category') {
      throw new DomainError('Tipo de regla inválido.', 400);
    }

    const matchValues = Array.from(
      new Set(
        (r.matchValues && r.matchValues.length > 0
          ? r.matchValues
          : r.matchValue
            ? [r.matchValue]
            : []
        )
          .map((v) => v.trim())
          .filter(Boolean)
      )
    );
    if (matchValues.length === 0) {
      throw new DomainError(
        `Debe elegir al menos una ${r.ruleType === 'brand' ? 'marca' : 'categoría'} para el grupo.`,
        400
      );
    }

    const allowedSkuIds = Array.from(
      new Set((r.allowedSkuIds || []).filter((sid) => activeSkuSet.has(sid)))
    );
    const matchValue = matchValues.join(' + ');
    const label = r.label?.trim() || matchValue;

    return {
      id,
      ruleType: r.ruleType,
      label,
      matchValue,
      matchValues,
      allowedSkuIds,
      requiredQty,
    };
  });
}

export async function createPack(input: {
  packCode?: string;
  name?: string;
  description?: string;
  salePriceCLP?: number;
  active?: boolean;
  rules?: PackRuleInput[];
}): Promise<PackView> {
  await ensureDatabaseSeeded();
  if (!input.packCode?.trim() || !input.name?.trim() || !input.rules || input.rules.length === 0) {
    throw new DomainError('Código, nombre y al menos una regla son obligatorios.', 400);
  }

  try {
    return await db.transaction(async (tx) => {
      const existingPacks = await tx
        .select({ packCode: packs.packCode })
        .from(packs)
        .where(eq(packs.active, true));
      if (existingPacks.some((p) => p.packCode.toLowerCase() === input.packCode!.trim().toLowerCase())) {
        throw new DomainError('Ya existe un pack activo con ese código.', 409);
      }

      const activeSkus = await tx.select().from(skus).where(eq(skus.active, true));
      const packId = `pack-${crypto.randomUUID().slice(0, 8)}`;
      const parsedRules = normalizePackRuleInputs(input.rules!, activeSkus, false);

      const createdPack: PackRecord = {
        id: packId,
        packCode: input.packCode!.trim().toUpperCase(),
        name: input.name!.trim(),
        description: input.description?.trim() || '',
        salePriceCLP: Math.max(500, Math.round(Number(input.salePriceCLP) || 10000)),
        active: typeof input.active === 'boolean' ? input.active : true,
        rules: parsedRules,
        createdAt: new Date().toISOString(),
      };

      await tx.insert(packs).values({
        id: createdPack.id,
        packCode: createdPack.packCode,
        name: createdPack.name,
        description: createdPack.description,
        salePriceCLP: createdPack.salePriceCLP,
        active: createdPack.active,
        createdAt: createdPack.createdAt,
      });

      await tx.insert(packRules).values(
        parsedRules.map((r) => ({
          id: r.id,
          packId: createdPack.id,
          ruleType: r.ruleType,
          skuId: r.skuId ?? null,
          label: r.label ?? '',
          matchValue: r.matchValue,
          matchValues: r.matchValues ?? [],
          allowedSkuIds: r.allowedSkuIds ?? [],
          requiredQty: r.requiredQty,
        }))
      );

      return toPackView(createdPack, activeSkus);
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database mutation failed (createPack):', error);
    throw new Error('No se pudo crear el pack.', { cause: error });
  }
}

export async function updatePack(
  id: string,
  input: {
    name?: string;
    description?: string;
    salePriceCLP?: number;
    active?: boolean;
    rules?: PackRuleInput[];
  }
): Promise<PackView> {
  await ensureDatabaseSeeded();
  try {
    return await db.transaction(async (tx) => {
      const [pack] = await tx.select().from(packs).where(eq(packs.id, id)).for('update');
      if (!pack) throw new DomainError('Pack no encontrado.', 404);

      const activeSkus = await tx.select().from(skus).where(eq(skus.active, true));

      const nextName = input.name?.trim() || pack.name;
      const nextDesc = typeof input.description === 'string' ? input.description.trim() : pack.description;
      const nextPrice =
        typeof input.salePriceCLP === 'number' && input.salePriceCLP >= 500
          ? Math.round(input.salePriceCLP)
          : pack.salePriceCLP;
      const nextActive = typeof input.active === 'boolean' ? input.active : pack.active;

      await tx
        .update(packs)
        .set({
          name: nextName,
          description: nextDesc,
          salePriceCLP: nextPrice,
          active: nextActive,
        })
        .where(eq(packs.id, id));

      let finalRules: PackRuleRecord[];
      if (input.rules) {
        if (input.rules.length === 0) {
          throw new DomainError('El pack debe mantener al menos una regla.', 400);
        }
        finalRules = normalizePackRuleInputs(input.rules, activeSkus, true);

        await tx.delete(packRules).where(eq(packRules.packId, id));
        await tx.insert(packRules).values(
          finalRules.map((r) => ({
            id: r.id,
            packId: id,
            ruleType: r.ruleType,
            skuId: r.skuId ?? null,
            label: r.label ?? '',
            matchValue: r.matchValue,
            matchValues: r.matchValues ?? [],
            allowedSkuIds: r.allowedSkuIds ?? [],
            requiredQty: r.requiredQty,
          }))
        );
      } else {
        const existingRules = await tx.select().from(packRules).where(eq(packRules.packId, id));
        finalRules = existingRules.map(mapPackRuleRow);
      }

      return toPackView(
        {
          id: pack.id,
          packCode: pack.packCode,
          name: nextName,
          description: nextDesc,
          salePriceCLP: nextPrice,
          active: nextActive,
          rules: finalRules,
          createdAt: pack.createdAt,
        },
        activeSkus
      );
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database mutation failed (updatePack):', error);
    throw new Error('No se pudo actualizar el pack.', { cause: error });
  }
}

export async function deletePack(id: string): Promise<void> {
  await ensureDatabaseSeeded();
  try {
    await db.transaction(async (tx) => {
      const [pack] = await tx.select().from(packs).where(eq(packs.id, id)).for('update');
      if (!pack) throw new DomainError('Pack no encontrado.', 404);

      const allOrders = await tx.select({ items: orders.items }).from(orders);
      const referencedInOrders = allOrders.some((o) => o.items.some((it) => it.packId === id));

      if (referencedInOrders) {
        await tx.update(packs).set({ active: false }).where(eq(packs.id, id));
      } else {
        await tx.delete(packs).where(eq(packs.id, id));
      }
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database mutation failed (deletePack):', error);
    throw new Error('No se pudo eliminar el pack.', { cause: error });
  }
}

function mapOrderRow(row: typeof orders.$inferSelect): OrderRecord {
  return {
    id: row.id,
    orderNumber: row.orderNumber,
    channel: row.channel as OrderChannel,
    customerName: row.customerName,
    customerPhone: row.customerPhone,
    shippingRegion: row.shippingRegion,
    shippingAddress: row.shippingAddress,
    shippingCostCLP: row.shippingCostCLP,
    discountCLP: row.discountCLP,
    status: row.status as OrderRecord['status'],
    totalCLP: row.totalCLP,
    paymentProofRef: row.paymentProofRef,
    notes: row.notes,
    pickedLines: row.pickedLines || {},
    reservedUntil: row.reservedUntil ?? undefined,
    paidAt: row.paidAt ?? undefined,
    dispatchedAt: row.dispatchedAt ?? undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    items: row.items,
    skuAllocations: row.skuAllocations,
  };
}

export async function releaseExpiredReservations(): Promise<number> {
  await ensureDatabaseSeeded();
  try {
    return await db.transaction(async (tx) => {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const pendingOrders = await tx
        .select()
        .from(orders)
        .where(eq(orders.status, 'pendiente_pago'))
        .for('update');

      const expired = pendingOrders.filter(
        (o) => o.reservedUntil && new Date(o.reservedUntil).getTime() <= nowMs
      );
      if (expired.length === 0) return 0;

      const expiredSkuIds = Array.from(
        new Set(expired.flatMap((ord) => ord.skuAllocations.map((a) => a.skuId)))
      );
      const lockedSkuRows =
        expiredSkuIds.length > 0
          ? await tx.select().from(skus).where(inArray(skus.id, expiredSkuIds)).for('update')
          : [];
      const skuMap = new Map(lockedSkuRows.map((s) => [s.id, s]));
      const touchedSkuIds = new Set<string>();
      const movementsToInsert: Array<typeof stockMovements.$inferInsert> = [];

      for (const ord of expired) {
        for (const alloc of ord.skuAllocations) {
          const sku = skuMap.get(alloc.skuId);
          if (!sku) continue;
          sku.stockReservadoOnline = Math.max(0, sku.stockReservadoOnline - alloc.qty);
          touchedSkuIds.add(sku.id);

          movementsToInsert.push({
            id: `mov-${crypto.randomUUID().slice(0, 8)}`,
            skuId: sku.id,
            skuName: `${sku.brand} ${sku.name} (${sku.flavor} ${sku.weightGrams}g)`,
            movementType: 'online_release',
            deltaFisico: 0,
            deltaOnline: -alloc.qty,
            deltaFeria: 0,
            referenceId: ord.id,
            actorEmail: 'worker@melivilu.cl',
            note: `Reserva expirada automáticamente (${ord.orderNumber})`,
            createdAt: nowIso,
          });
        }

        const nextNotes = ord.notes
          ? `${ord.notes} · Expirada automáticamente`
          : 'Expirada automáticamente';
        await tx
          .update(orders)
          .set({ status: 'cancelado', notes: nextNotes, updatedAt: nowIso })
          .where(eq(orders.id, ord.id));
      }

      for (const skuId of touchedSkuIds) {
        const sku = skuMap.get(skuId)!;
        await tx
          .update(skus)
          .set({ stockReservadoOnline: sku.stockReservadoOnline, updatedAt: nowIso })
          .where(eq(skus.id, sku.id));
      }

      if (movementsToInsert.length > 0) {
        await tx.insert(stockMovements).values(movementsToInsert);
      }

      return expired.length;
    });
  } catch (error) {
    console.error('Database releaseExpiredReservations failed:', error);
    return 0;
  }
}

export async function listOrders(): Promise<OrderRecord[]> {
  await ensureDatabaseSeeded();
  try {
    const rows = await db.select().from(orders).orderBy(desc(orders.createdAt));
    return rows.map(mapOrderRow);
  } catch (error) {
    console.error('Database query failed (listOrders):', error);
    throw new Error('No se pudieron cargar los pedidos.', { cause: error });
  }
}

export async function createOrder(input: CreateOrderInput, actorEmail = ''): Promise<OrderRecord> {
  await ensureDatabaseSeeded();
  try {
    return await db.transaction(async (tx) => {
      const [lockedSkus, packRows, settingsRows, countRows] = await Promise.all([
        tx.select().from(skus).where(eq(skus.active, true)).for('update'),
        tx.select().from(packs).where(eq(packs.active, true)),
        tx.select().from(systemSettings).where(eq(systemSettings.id, 1)),
        tx.select({ total: count() }).from(orders),
      ]);
      const ruleRows =
        packRows.length > 0
          ? await tx
              .select()
              .from(packRules)
              .where(
                inArray(
                  packRules.packId,
                  packRows.map((p) => p.id)
                )
              )
          : [];

      const rulesByPack = new Map<string, PackRuleRecord[]>();
      for (const r of ruleRows) {
        const arr = rulesByPack.get(r.packId) || [];
        arr.push(mapPackRuleRow(r));
        rulesByPack.set(r.packId, arr);
      }

      const activePacks: PackRecord[] = packRows.map((p) => ({
        ...p,
        rules: rulesByPack.get(p.id) || [],
      }));

      const settingsRow = settingsRows[0];
      const existingOrderCount = Number(countRows[0]?.total ?? 0);

      const { order, skuDemand, movements } = computeOrderReservationPlan({
        allSkus: lockedSkus,
        allPacks: activePacks,
        input,
        defaultReserveMinutes: settingsRow?.reserveExpirationMinutes ?? 30,
        nextSequenceNumber: existingOrderCount + 101,
      });

      const skuMap = new Map(lockedSkus.map((s) => [s.id, s]));
      for (const [skuId, qty] of skuDemand.entries()) {
        const sku = skuMap.get(skuId)!;
        await tx
          .update(skus)
          .set({
            stockReservadoOnline: sku.stockReservadoOnline + qty,
            updatedAt: order.createdAt,
          })
          .where(eq(skus.id, skuId));
      }

      await tx.insert(orders).values({
        id: order.id,
        orderNumber: order.orderNumber,
        channel: order.channel,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        shippingRegion: order.shippingRegion,
        shippingAddress: order.shippingAddress,
        shippingCostCLP: order.shippingCostCLP,
        discountCLP: order.discountCLP,
        status: order.status,
        totalCLP: order.totalCLP,
        paymentProofRef: order.paymentProofRef,
        notes: order.notes,
        pickedLines: order.pickedLines,
        items: order.items,
        skuAllocations: order.skuAllocations,
        reservedUntil: order.reservedUntil ?? null,
        paidAt: null,
        dispatchedAt: null,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
      });

      if (movements.length > 0) {
        await tx.insert(stockMovements).values(
          movements.map((m) => ({
            ...m,
            actorEmail,
          }))
        );
      }

      return order;
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database mutation failed (createOrder):', error);
    throw new Error('No se pudo crear la reserva del pedido.', { cause: error });
  }
}

export async function updateOrderPicking(
  orderId: string,
  pickedLines: Record<string, boolean>
): Promise<OrderRecord> {
  await ensureDatabaseSeeded();
  try {
    return await db.transaction(async (tx) => {
      const [ord] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update');
      if (!ord) throw new DomainError('Pedido no encontrado.', 404);
      const cleanPicked: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(pickedLines || {})) {
        if (typeof v === 'boolean' && v) cleanPicked[k] = true;
      }
      const [updated] = await tx
        .update(orders)
        .set({ pickedLines: cleanPicked, updatedAt: new Date().toISOString() })
        .where(eq(orders.id, orderId))
        .returning();
      return mapOrderRow(updated);
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database mutation failed (updateOrderPicking):', error);
    throw new Error('No se pudo guardar el avance de armado.', { cause: error });
  }
}

export async function confirmOrderPayment(
  orderId: string,
  paymentProofRef?: string,
  actorEmail = ''
): Promise<OrderRecord> {
  await ensureDatabaseSeeded();
  try {
    return await db.transaction(async (tx) => {
      const [ord] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update');
      if (!ord) throw new DomainError('Pedido no encontrado.', 404);
      if (ord.status !== 'pendiente_pago') {
        throw new DomainError(`El pedido está en estado ${ord.status}.`, 409);
      }

      const skuIds = ord.skuAllocations.map((a) => a.skuId);
      const lockedSkus =
        skuIds.length > 0
          ? await tx.select().from(skus).where(inArray(skus.id, skuIds)).for('update')
          : [];
      const skuMap = new Map(lockedSkus.map((s) => [s.id, s]));

      const now = new Date().toISOString();
      const movementsToInsert: Array<typeof stockMovements.$inferInsert> = [];
      for (const alloc of ord.skuAllocations) {
        const sku = skuMap.get(alloc.skuId);
        if (!sku) throw new DomainError('SKU del pedido no encontrado.', 404);
        await tx
          .update(skus)
          .set({
            stockFisico: sku.stockFisico - alloc.qty,
            stockReservadoOnline: Math.max(0, sku.stockReservadoOnline - alloc.qty),
            updatedAt: now,
          })
          .where(eq(skus.id, sku.id));

        movementsToInsert.push({
          id: `mov-${crypto.randomUUID().slice(0, 8)}`,
          skuId: sku.id,
          skuName: `${sku.brand} ${sku.name} (${sku.flavor} ${sku.weightGrams}g)`,
          movementType: 'online_confirm',
          deltaFisico: -alloc.qty,
          deltaOnline: -alloc.qty,
          deltaFeria: 0,
          referenceId: ord.id,
          actorEmail,
          note: `Pago confirmado ${ord.orderNumber}`,
          createdAt: now,
        });
      }

      if (movementsToInsert.length > 0) {
        await tx.insert(stockMovements).values(movementsToInsert);
      }

      const [updated] = await tx
        .update(orders)
        .set({
          status: 'pagado',
          paymentProofRef: paymentProofRef?.trim() || ord.paymentProofRef,
          paidAt: now,
          updatedAt: now,
        })
        .where(eq(orders.id, orderId))
        .returning();

      return mapOrderRow(updated);
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database mutation failed (confirmOrderPayment):', error);
    throw new Error('No se pudo confirmar el pago.', { cause: error });
  }
}

export async function dispatchOrder(orderId: string, notes?: string): Promise<OrderRecord> {
  await ensureDatabaseSeeded();
  try {
    return await db.transaction(async (tx) => {
      const [ord] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update');
      if (!ord) throw new DomainError('Pedido no encontrado.', 404);
      if (ord.status !== 'pagado') {
        throw new DomainError('Solo pedidos pagados pueden marcarse como despachados.', 409);
      }

      const now = new Date().toISOString();
      const [updated] = await tx
        .update(orders)
        .set({
          status: 'despachado',
          dispatchedAt: now,
          updatedAt: now,
          notes: notes?.trim() || ord.notes,
        })
        .where(eq(orders.id, orderId))
        .returning();

      return mapOrderRow(updated);
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database mutation failed (dispatchOrder):', error);
    throw new Error('No se pudo marcar el pedido como despachado.', { cause: error });
  }
}

export async function cancelOrder(orderId: string, actorEmail = ''): Promise<OrderRecord> {
  await ensureDatabaseSeeded();
  try {
    return await db.transaction(async (tx) => {
      const [ord] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update');
      if (!ord) throw new DomainError('Pedido no encontrado.', 404);
      if (ord.status === 'despachado' || ord.status === 'cancelado') {
        throw new DomainError(`No se puede cancelar un pedido en estado ${ord.status}.`, 409);
      }

      const skuIds = ord.skuAllocations.map((a) => a.skuId);
      const lockedSkus =
        skuIds.length > 0
          ? await tx.select().from(skus).where(inArray(skus.id, skuIds)).for('update')
          : [];
      const skuMap = new Map(lockedSkus.map((s) => [s.id, s]));

      const now = new Date().toISOString();
      const movementsToInsert: Array<typeof stockMovements.$inferInsert> = [];
      for (const alloc of ord.skuAllocations) {
        const sku = skuMap.get(alloc.skuId);
        if (!sku) continue;
        if (ord.status === 'pendiente_pago') {
          await tx
            .update(skus)
            .set({
              stockReservadoOnline: Math.max(0, sku.stockReservadoOnline - alloc.qty),
              updatedAt: now,
            })
            .where(eq(skus.id, sku.id));
          movementsToInsert.push({
            id: `mov-${crypto.randomUUID().slice(0, 8)}`,
            skuId: sku.id,
            skuName: `${sku.brand} ${sku.name} (${sku.flavor} ${sku.weightGrams}g)`,
            movementType: 'online_release',
            deltaFisico: 0,
            deltaOnline: -alloc.qty,
            deltaFeria: 0,
            referenceId: ord.id,
            actorEmail,
            note: `Reserva liberada por cancelación ${ord.orderNumber}`,
            createdAt: now,
          });
        } else if (ord.status === 'pagado') {
          await tx
            .update(skus)
            .set({
              stockFisico: sku.stockFisico + alloc.qty,
              updatedAt: now,
            })
            .where(eq(skus.id, sku.id));
          movementsToInsert.push({
            id: `mov-${crypto.randomUUID().slice(0, 8)}`,
            skuId: sku.id,
            skuName: `${sku.brand} ${sku.name} (${sku.flavor} ${sku.weightGrams}g)`,
            movementType: 'restock',
            deltaFisico: alloc.qty,
            deltaOnline: 0,
            deltaFeria: 0,
            referenceId: ord.id,
            actorEmail,
            note: `Reintegro por anulación de pedido pagado ${ord.orderNumber}`,
            createdAt: now,
          });
        }
      }

      if (movementsToInsert.length > 0) {
        await tx.insert(stockMovements).values(movementsToInsert);
      }

      const [updated] = await tx
        .update(orders)
        .set({ status: 'cancelado', updatedAt: now })
        .where(eq(orders.id, orderId))
        .returning();

      return mapOrderRow(updated);
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database mutation failed (cancelOrder):', error);
    throw new Error('No se pudo cancelar el pedido.', { cause: error });
  }
}

export async function attachOrderPaymentProof(
  orderId: string,
  paymentProofRef: string,
  note?: string
): Promise<OrderRecord> {
  await ensureDatabaseSeeded();
  if (!paymentProofRef?.trim()) {
    throw new DomainError('paymentProofRef es requerido', 400);
  }
  try {
    return await db.transaction(async (tx) => {
      const [ord] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update');
      if (!ord) throw new DomainError('Pedido no encontrado.', 404);
      const [updated] = await tx
        .update(orders)
        .set({
          paymentProofRef: paymentProofRef.trim(),
          notes: note?.trim() || ord.notes,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(orders.id, orderId))
        .returning();
      return mapOrderRow(updated);
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database mutation failed (attachOrderPaymentProof):', error);
    throw new Error('No se pudo registrar el comprobante.', { cause: error });
  }
}

export async function listFeriaSessions(): Promise<FeriaSessionRecord[]> {
  await ensureDatabaseSeeded();
  try {
    const rows = await db.select().from(feriaSessions).orderBy(desc(feriaSessions.openedAt));
    return rows.map((s) => ({
      id: s.id,
      location: s.location,
      sessionDate: s.sessionDate,
      status: s.status as 'abierta' | 'cerrada',
      openedBy: s.openedBy,
      closedBy: s.closedBy ?? undefined,
      estimatedRevenueCLP: s.estimatedRevenueCLP,
      notes: s.notes,
      openedAt: s.openedAt,
      closedAt: s.closedAt ?? undefined,
      items: s.items,
    }));
  } catch (error) {
    console.error('Database query failed (listFeriaSessions):', error);
    throw new Error('No se pudieron cargar las jornadas de feria.', { cause: error });
  }
}

export async function openFeriaSession(input: {
  location?: string;
  notes?: string;
  items?: Array<{ skuId: string; loadedQty: number }>;
  openedBy: string;
  actorEmail: string;
}): Promise<FeriaSessionRecord> {
  await ensureDatabaseSeeded();
  if (!input.items || input.items.length === 0) {
    throw new DomainError('Debes cargar al menos un producto para abrir la feria.', 400);
  }

  try {
    return await db.transaction(async (tx) => {
      const openExisting = await tx
        .select()
        .from(feriaSessions)
        .where(eq(feriaSessions.status, 'abierta'))
        .for('update');
      if (openExisting.length > 0) {
        throw new DomainError(
          `Ya existe una jornada abierta (${openExisting[0].location}). Ciérrala antes de abrir otra.`,
          409
        );
      }

      const skuIds = input.items!.map((i) => i.skuId);
      const lockedSkus = await tx.select().from(skus).where(inArray(skus.id, skuIds)).for('update');
      const skuMap = new Map(lockedSkus.map((s) => [s.id, s]));

      const cleanLocation = input.location?.trim() || 'Feria Libre Colina (Domingo)';
      const now = new Date().toISOString();
      const sessionId = `feria-${crypto.randomUUID().slice(0, 8)}`;

      const feriaItems = input.items!.map((it) => {
        if (!Number.isInteger(it.loadedQty) || it.loadedQty <= 0) {
          throw new DomainError('Las cantidades cargadas deben ser enteros mayores a 0.', 400);
        }
        const sku = skuMap.get(it.skuId);
        if (!sku || !sku.active) throw new DomainError('SKU no encontrado.', 404);
        const disponible = sku.stockFisico - sku.stockReservadoOnline - sku.stockEnFeria;
        if (disponible < it.loadedQty) {
          throw new DomainError(
            `Stock insuficiente para ${sku.brand} ${sku.name} (${sku.flavor}): disponible ${disponible}, cargado ${it.loadedQty}.`,
            409
          );
        }
        sku.stockEnFeria += it.loadedQty;

        return {
          skuId: sku.id,
          skuCode: sku.skuCode,
          brand: sku.brand,
          name: sku.name,
          flavor: sku.flavor,
          weightGrams: sku.weightGrams,
          loadedQty: it.loadedQty,
          leftoverQty: null,
          soldQty: null,
          unitCostCLP: sku.unitCostCLP,
          unitPriceCLP: sku.salePriceCLP,
        };
      });

      const movementsToInsert: Array<typeof stockMovements.$inferInsert> = [];
      for (const item of feriaItems) {
        const sku = skuMap.get(item.skuId)!;
        await tx
          .update(skus)
          .set({ stockEnFeria: sku.stockEnFeria, updatedAt: now })
          .where(eq(skus.id, sku.id));
        movementsToInsert.push({
          id: `mov-${crypto.randomUUID().slice(0, 8)}`,
          skuId: sku.id,
          skuName: `${sku.brand} ${sku.name} (${sku.flavor} ${sku.weightGrams}g)`,
          movementType: 'feria_load',
          deltaFisico: 0,
          deltaOnline: 0,
          deltaFeria: item.loadedQty,
          referenceId: sessionId,
          actorEmail: input.actorEmail,
          note: `Carga a ${cleanLocation}`,
          createdAt: now,
        });
      }

      if (movementsToInsert.length > 0) {
        await tx.insert(stockMovements).values(movementsToInsert);
      }

      const newSession: FeriaSessionRecord = {
        id: sessionId,
        location: cleanLocation,
        sessionDate: now.slice(0, 10),
        status: 'abierta',
        openedBy: input.openedBy,
        estimatedRevenueCLP: 0,
        notes: input.notes?.trim() || '',
        openedAt: now,
        items: feriaItems,
      };

      await tx.insert(feriaSessions).values({
        id: newSession.id,
        location: newSession.location,
        sessionDate: newSession.sessionDate,
        status: newSession.status,
        openedBy: newSession.openedBy,
        closedBy: null,
        estimatedRevenueCLP: 0,
        notes: newSession.notes,
        openedAt: newSession.openedAt,
        closedAt: null,
        items: newSession.items,
      });

      return newSession;
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database mutation failed (openFeriaSession):', error);
    throw new Error('No se pudo abrir la jornada de feria.', { cause: error });
  }
}

export async function closeFeriaSession(input: {
  sessionId: string;
  notes?: string;
  items: Array<{ skuId: string; leftoverQty: number }>;
  closedBy: string;
  actorEmail: string;
}): Promise<FeriaSessionRecord> {
  await ensureDatabaseSeeded();
  const leftoverMap = new Map<string, number>();
  for (const it of input.items ?? []) {
    if (!Number.isInteger(it.leftoverQty) || it.leftoverQty < 0) {
      throw new DomainError('El sobrante debe ser un número entero mayor o igual a 0.', 400);
    }
    leftoverMap.set(it.skuId, it.leftoverQty);
  }

  try {
    return await db.transaction(async (tx) => {
      const [sess] = await tx
        .select()
        .from(feriaSessions)
        .where(eq(feriaSessions.id, input.sessionId))
        .for('update');
      if (!sess) throw new DomainError('Jornada de feria no encontrada.', 404);
      if (sess.status !== 'abierta') throw new DomainError('Esta jornada ya fue cerrada.', 409);

      const skuIds = sess.items.map((i) => i.skuId);
      const lockedSkus =
        skuIds.length > 0
          ? await tx.select().from(skus).where(inArray(skus.id, skuIds)).for('update')
          : [];
      const skuMap = new Map(lockedSkus.map((s) => [s.id, s]));

      const now = new Date().toISOString();
      let estimatedRevenue = 0;

      const updatedItems = sess.items.map((item) => {
        const leftover = leftoverMap.get(item.skuId) ?? 0;
        if (leftover > item.loadedQty) {
          throw new DomainError(
            `El sobrante de ${item.brand} ${item.name} (${leftover}) no puede superar lo cargado (${item.loadedQty}).`,
            409
          );
        }
        const sold = item.loadedQty - leftover;
        estimatedRevenue += sold * item.unitPriceCLP;
        return {
          ...item,
          leftoverQty: leftover,
          soldQty: sold,
        };
      });

      const movementsToInsert: Array<typeof stockMovements.$inferInsert> = [];
      for (const item of updatedItems) {
        const sku = skuMap.get(item.skuId);
        if (!sku) continue;
        const sold = item.soldQty ?? 0;
        const leftover = item.leftoverQty ?? 0;

        await tx
          .update(skus)
          .set({
            stockFisico: Math.max(0, sku.stockFisico - sold),
            stockEnFeria: Math.max(0, sku.stockEnFeria - item.loadedQty),
            updatedAt: now,
          })
          .where(eq(skus.id, sku.id));

        if (sold > 0) {
          movementsToInsert.push({
            id: `mov-${crypto.randomUUID().slice(0, 8)}`,
            skuId: sku.id,
            skuName: `${sku.brand} ${sku.name} (${sku.flavor} ${sku.weightGrams}g)`,
            movementType: 'feria_sale',
            deltaFisico: -sold,
            deltaOnline: 0,
            deltaFeria: -sold,
            referenceId: sess.id,
            actorEmail: input.actorEmail,
            note: `Venta ${sess.location} (cargó ${item.loadedQty}, sobró ${leftover})`,
            createdAt: now,
          });
        }
        if (leftover > 0) {
          movementsToInsert.push({
            id: `mov-${crypto.randomUUID().slice(0, 8)}`,
            skuId: sku.id,
            skuName: `${sku.brand} ${sku.name} (${sku.flavor} ${sku.weightGrams}g)`,
            movementType: 'feria_return',
            deltaFisico: 0,
            deltaOnline: 0,
            deltaFeria: -leftover,
            referenceId: sess.id,
            actorEmail: input.actorEmail,
            note: `Reintegro sobrante ${sess.location} a disponible online`,
            createdAt: now,
          });
        }
      }

      if (movementsToInsert.length > 0) {
        await tx.insert(stockMovements).values(movementsToInsert);
      }

      const [closed] = await tx
        .update(feriaSessions)
        .set({
          status: 'cerrada',
          closedBy: input.closedBy,
          estimatedRevenueCLP: estimatedRevenue,
          closedAt: now,
          notes: input.notes?.trim() || sess.notes,
          items: updatedItems,
        })
        .where(eq(feriaSessions.id, sess.id))
        .returning();

      return {
        id: closed.id,
        location: closed.location,
        sessionDate: closed.sessionDate,
        status: 'cerrada',
        openedBy: closed.openedBy,
        closedBy: closed.closedBy ?? undefined,
        estimatedRevenueCLP: closed.estimatedRevenueCLP,
        notes: closed.notes,
        openedAt: closed.openedAt,
        closedAt: closed.closedAt ?? undefined,
        items: closed.items,
      };
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database mutation failed (closeFeriaSession):', error);
    throw new Error('No se pudo cerrar la jornada de feria.', { cause: error });
  }
}

export async function listMovements(limit = 150): Promise<StockMovementRecord[]> {
  await ensureDatabaseSeeded();
  try {
    const rows = await db
      .select()
      .from(stockMovements)
      .orderBy(desc(stockMovements.createdAt))
      .limit(Math.min(500, Math.max(10, limit)));
    return rows.map((m) => ({
      id: m.id,
      skuId: m.skuId,
      skuName: m.skuName,
      movementType: m.movementType as StockMovementRecord['movementType'],
      deltaFisico: m.deltaFisico,
      deltaOnline: m.deltaOnline,
      deltaFeria: m.deltaFeria,
      referenceId: m.referenceId ?? undefined,
      actorEmail: m.actorEmail,
      note: m.note,
      createdAt: m.createdAt,
    }));
  } catch (error) {
    console.error('Database query failed (listMovements):', error);
    throw new Error('No se pudo cargar el historial Kardex.', { cause: error });
  }
}

function mapPOSSaleRow(row: typeof posSales.$inferSelect): POSSaleRecord {
  return {
    id: row.id,
    saleNumber: row.saleNumber,
    documentType: row.documentType as POSDocumentType,
    paymentMethod: row.paymentMethod as POSPaymentMethod,
    customerName: row.customerName,
    subtotalCLP: row.subtotalCLP,
    discountCLP: row.discountCLP,
    totalCLP: row.totalCLP,
    amountPaidCLP: row.amountPaidCLP,
    changeCLP: row.changeCLP,
    notes: row.notes,
    status: row.status as POSSaleRecord['status'],
    cashierEmail: row.cashierEmail,
    items: row.items,
    skuAllocations: row.skuAllocations,
    createdAt: row.createdAt,
  };
}

export async function listPOSSales(limit = 100): Promise<POSSaleRecord[]> {
  await ensureDatabaseSeeded();
  try {
    const rows = await db
      .select()
      .from(posSales)
      .orderBy(desc(posSales.createdAt))
      .limit(Math.min(300, Math.max(10, limit)));
    return rows.map(mapPOSSaleRow);
  } catch (error) {
    console.error('Database query failed (listPOSSales):', error);
    throw new Error('No se pudo cargar el historial de ventas POS.', { cause: error });
  }
}

export async function createPOSSale(
  input: CreatePOSSaleInput,
  actorEmail = '',
  actorRole: 'admin' | 'operador' = 'operador'
): Promise<POSSaleRecord> {
  await ensureDatabaseSeeded();
  try {
    return await db.transaction(async (tx) => {
      const [lockedSkus, packRows, countRows] = await Promise.all([
        tx.select().from(skus).where(eq(skus.active, true)).for('update'),
        tx.select().from(packs).where(eq(packs.active, true)),
        tx.select({ total: count() }).from(posSales),
      ]);
      const ruleRows =
        packRows.length > 0
          ? await tx
              .select()
              .from(packRules)
              .where(
                inArray(
                  packRules.packId,
                  packRows.map((p) => p.id)
                )
              )
          : [];

      const rulesByPack = new Map<string, PackRuleRecord[]>();
      for (const r of ruleRows) {
        const arr = rulesByPack.get(r.packId) || [];
        arr.push(mapPackRuleRow(r));
        rulesByPack.set(r.packId, arr);
      }

      const activePacks: PackRecord[] = packRows.map((p) => ({
        ...p,
        rules: rulesByPack.get(p.id) || [],
      }));

      const existingPosCount = Number(countRows[0]?.total ?? 0);
      const { sale, skuDemand, movements } = computePOSSalePlan({
        allSkus: lockedSkus,
        allPacks: activePacks,
        input,
        nextSequenceNumber: existingPosCount + 1,
        actorEmail,
        actorRole,
      });

      const skuMap = new Map(lockedSkus.map((s) => [s.id, s]));
      for (const [skuId, qty] of skuDemand.entries()) {
        const sku = skuMap.get(skuId)!;
        await tx
          .update(skus)
          .set({
            stockFisico: sku.stockFisico - qty,
            updatedAt: sale.createdAt,
          })
          .where(eq(skus.id, skuId));
      }

      await tx.insert(posSales).values({
        id: sale.id,
        saleNumber: sale.saleNumber,
        documentType: sale.documentType,
        paymentMethod: sale.paymentMethod,
        customerName: sale.customerName,
        subtotalCLP: sale.subtotalCLP,
        discountCLP: sale.discountCLP,
        totalCLP: sale.totalCLP,
        amountPaidCLP: sale.amountPaidCLP,
        changeCLP: sale.changeCLP,
        notes: sale.notes,
        status: sale.status,
        cashierEmail: sale.cashierEmail,
        items: sale.items,
        skuAllocations: sale.skuAllocations,
        createdAt: sale.createdAt,
      });

      if (movements.length > 0) {
        await tx.insert(stockMovements).values(movements);
      }

      return sale;
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database mutation failed (createPOSSale):', error);
    throw new Error('No se pudo registrar la venta en el punto de venta.', { cause: error });
  }
}

export async function voidPOSSale(saleId: string, actorEmail = ''): Promise<POSSaleRecord> {
  await ensureDatabaseSeeded();
  try {
    return await db.transaction(async (tx) => {
      const [saleRow] = await tx
        .select()
        .from(posSales)
        .where(eq(posSales.id, saleId))
        .for('update');
      if (!saleRow) throw new DomainError('Venta POS no encontrada.', 404);
      if (saleRow.status === 'anulada') {
        throw new DomainError('Esta venta POS ya fue anulada.', 409);
      }

      const skuIds = saleRow.skuAllocations.map((a) => a.skuId);
      const lockedSkus =
        skuIds.length > 0
          ? await tx.select().from(skus).where(inArray(skus.id, skuIds)).for('update')
          : [];
      const skuMap = new Map(lockedSkus.map((s) => [s.id, s]));
      const now = new Date().toISOString();
      const movementsToInsert: Array<typeof stockMovements.$inferInsert> = [];

      for (const alloc of saleRow.skuAllocations) {
        const sku = skuMap.get(alloc.skuId);
        if (!sku) continue;
        await tx
          .update(skus)
          .set({
            stockFisico: sku.stockFisico + alloc.qty,
            updatedAt: now,
          })
          .where(eq(skus.id, sku.id));

        movementsToInsert.push({
          id: `mov-${crypto.randomUUID().slice(0, 8)}`,
          skuId: sku.id,
          skuName: `${sku.brand} ${sku.name} (${sku.flavor} ${sku.weightGrams}g)`,
          movementType: 'pos_void',
          deltaFisico: alloc.qty,
          deltaOnline: 0,
          deltaFeria: 0,
          referenceId: saleRow.id,
          actorEmail,
          note: `Anulación venta POS ${saleRow.saleNumber}`,
          createdAt: now,
        });
      }

      if (movementsToInsert.length > 0) {
        await tx.insert(stockMovements).values(movementsToInsert);
      }

      const [updated] = await tx
        .update(posSales)
        .set({ status: 'anulada' })
        .where(eq(posSales.id, saleId))
        .returning();

      return mapPOSSaleRow(updated);
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    console.error('Database mutation failed (voidPOSSale):', error);
    throw new Error('No se pudo anular la venta POS.', { cause: error });
  }
}

export async function resetDemoDataForProduction(
  mode: 'clear_activity' | 'wipe_all',
  zeroStock: boolean
): Promise<void> {
  await ensureDatabaseSeeded();
  try {
    await db.transaction(async (tx) => {
      await tx.delete(stockMovements);
      await tx.delete(orders);
      await tx.delete(posSales);
      await tx.delete(feriaSessions);

      if (mode === 'wipe_all') {
        await tx.delete(packRules);
        await tx.delete(packs);
        await tx.delete(skus);
      } else {
        await tx.update(skus).set({
          stockReservadoOnline: 0,
          stockEnFeria: 0,
          ...(zeroStock ? { stockFisico: 0 } : {}),
          updatedAt: new Date().toISOString(),
        });
      }

      await tx
        .update(systemSettings)
        .set({ seeded: true, updatedAt: new Date() })
        .where(eq(systemSettings.id, 1));
    });
    cachedSettings = null;
  } catch (error) {
    console.error('Database mutation failed (resetDemoDataForProduction):', error);
    throw new Error('No se pudo reiniciar la bodega para producción.', { cause: error });
  }
}

function computeDashboardMetricsFromSnapshot(input: {
  skuRows: SKURecord[];
  orderRows: OrderRecord[];
  feriaRows: FeriaSessionRecord[];
  posRows?: POSSaleRecord[];
  settings: SystemSettings;
  params: { range: string; from: string; to: string };
}) {
  const { skuRows, orderRows, feriaRows, posRows = [], settings, params } = input;
  const now = new Date();
  let fromMs = now.getTime() - 30 * 86400 * 1000;
  let toMs = now.getTime() + 86400 * 1000;

  if (params.range === 'week') {
    fromMs = now.getTime() - 7 * 86400 * 1000;
  } else if (params.range === 'custom' && params.from && params.to) {
    const f = new Date(`${params.from}T00:00:00`).getTime();
    const t = new Date(`${params.to}T23:59:59`).getTime();
    if (!Number.isNaN(f) && !Number.isNaN(t)) {
      fromMs = f;
      toMs = t;
    }
  }

    const activeSkus = skuRows.map(toSKUView);
    const skuMap = new Map(activeSkus.map((s) => [s.id, s]));

    let capitalCostCLP = 0;
    let potentialRetailCLP = 0;
    const brandAgg = new Map<
      string,
      { brand: string; totalUnits: number; costCapitalCLP: number; retailValueCLP: number }
    >();

    for (const s of activeSkus) {
      const costVal = s.stockFisico * s.unitCostCLP;
      const retailVal = s.stockFisico * s.salePriceCLP;
      capitalCostCLP += costVal;
      potentialRetailCLP += retailVal;

      const cur = brandAgg.get(s.brand) || {
        brand: s.brand,
        totalUnits: 0,
        costCapitalCLP: 0,
        retailValueCLP: 0,
      };
      cur.totalUnits += s.stockFisico;
      cur.costCapitalCLP += costVal;
      cur.retailValueCLP += retailVal;
      brandAgg.set(s.brand, cur);
    }

    const projectedGrossProfitCLP = potentialRetailCLP - capitalCostCLP;
    const projectedMarginPct =
      potentialRetailCLP > 0 ? (projectedGrossProfitCLP * 100) / potentialRetailCLP : 0;

    const byBrand = Array.from(brandAgg.values())
      .map((b) => ({
        ...b,
        shareOfCapitalPct: capitalCostCLP > 0 ? (b.costCapitalCLP * 100) / capitalCostCLP : 0,
      }))
      .sort((a, b) => b.costCapitalCLP - a.costCapitalCLP);

    const bySKU = activeSkus
      .map((s) => ({
        id: s.id,
        skuCode: s.skuCode,
        brand: s.brand,
        name: s.name,
        flavor: s.flavor,
        weightGrams: s.weightGrams,
        stockFisico: s.stockFisico,
        stockDisponible: s.stockDisponible,
        unitCostCLP: s.unitCostCLP,
        salePriceCLP: s.salePriceCLP,
        capitalCostCLP: s.stockFisico * s.unitCostCLP,
        retailValueCLP: s.stockFisico * s.salePriceCLP,
        marginPct: s.salePriceCLP > 0 ? ((s.salePriceCLP - s.unitCostCLP) * 100) / s.salePriceCLP : 0,
      }))
      .sort((a, b) => b.capitalCostCLP - a.capitalCostCLP);

    const productSales = new Map<
      string,
      { skuId: string; label: string; onlineUnits: number; feriaUnits: number; totalUnits: number; revenueCLP: number }
    >();
    const addSale = (skuId: string, units: number, revenue: number, isOnline: boolean) => {
      const sku = skuMap.get(skuId);
      if (!sku) return;
      const cur = productSales.get(skuId) || {
        skuId,
        label: `${sku.brand} · ${sku.name} (${sku.flavor} ${sku.weightGrams}g)`,
        onlineUnits: 0,
        feriaUnits: 0,
        totalUnits: 0,
        revenueCLP: 0,
      };
      if (isOnline) cur.onlineUnits += units;
      else cur.feriaUnits += units;
      cur.totalUnits += units;
      cur.revenueCLP += revenue;
      productSales.set(skuId, cur);
    };

    let onlineRevenueCLP = 0;
    let onlineCOGSCLP = 0;
    let onlineOrderCount = 0;

    for (const o of orderRows) {
      if (o.status !== 'pagado' && o.status !== 'despachado') continue;
      const ts = new Date(o.paidAt || o.createdAt).getTime();
      if (ts < fromMs || ts > toMs) continue;
      onlineOrderCount += 1;
      const productRevenue = Math.max(0, o.totalCLP - (o.shippingCostCLP || 0));
      onlineRevenueCLP += productRevenue;

      let orderUnits = 0;
      for (const alloc of o.skuAllocations) {
        const unitCost = alloc.unitCostCLP || skuMap.get(alloc.skuId)?.unitCostCLP || 0;
        onlineCOGSCLP += alloc.qty * unitCost;
        orderUnits += alloc.qty;
      }
      for (const alloc of o.skuAllocations) {
        const approxRev = orderUnits > 0 ? Math.round((productRevenue * alloc.qty) / orderUnits) : 0;
        addSale(alloc.skuId, alloc.qty, approxRev, true);
      }
    }

    let feriaRevenueCLP = 0;
    let feriaCOGSCLP = 0;
    let feriaSessionCount = 0;

    for (const sess of feriaRows) {
      if (sess.status !== 'cerrada') continue;
      const ts = new Date(sess.openedAt).getTime();
      if (ts < fromMs || ts > toMs) continue;
      feriaSessionCount += 1;
      feriaRevenueCLP += sess.estimatedRevenueCLP;

      for (const item of sess.items) {
        const sold = item.soldQty ?? 0;
        const unitCost = item.unitCostCLP || skuMap.get(item.skuId)?.unitCostCLP || 0;
        feriaCOGSCLP += sold * unitCost;
        if (sold > 0) {
          addSale(item.skuId, sold, sold * item.unitPriceCLP, false);
        }
      }
    }

    let posRevenueCLP = 0;
    let posCOGSCLP = 0;
    let posSaleCount = 0;

    for (const sale of posRows) {
      if (sale.status !== 'completada') continue;
      const ts = new Date(sale.createdAt).getTime();
      if (ts < fromMs || ts > toMs) continue;
      posSaleCount += 1;
      posRevenueCLP += sale.totalCLP;

      let saleUnits = 0;
      for (const alloc of sale.skuAllocations) {
        const unitCost = alloc.unitCostCLP || skuMap.get(alloc.skuId)?.unitCostCLP || 0;
        posCOGSCLP += alloc.qty * unitCost;
        saleUnits += alloc.qty;
      }
      for (const alloc of sale.skuAllocations) {
        const approxRev = saleUnits > 0 ? Math.round((sale.totalCLP * alloc.qty) / saleUnits) : 0;
        addSale(alloc.skuId, alloc.qty, approxRev, false);
      }
    }

    const salesRanking = Array.from(productSales.values()).sort((a, b) => b.totalUnits - a.totalUnits);
    const lowRotationSKUs = activeSkus
      .filter((s) => (productSales.get(s.id)?.totalUnits ?? 0) === 0 && s.stockFisico > 0)
      .map((s) => ({
        id: s.id,
        label: `${s.brand} · ${s.name} (${s.flavor} ${s.weightGrams}g)`,
        stockFisico: s.stockFisico,
        capitalCostCLP: s.stockFisico * s.unitCostCLP,
      }))
      .sort((a, b) => b.capitalCostCLP - a.capitalCostCLP);

    const globalMin = settings.globalMinStockThreshold ?? 25;
    const alertDays = settings.expirationAlertDays ?? 30;

    const criticalStockAlerts = activeSkus
      .filter((s) => {
        const threshold = s.minStock > 0 ? s.minStock : globalMin;
        return s.stockDisponible <= threshold;
      })
      .map((s) => ({
        id: s.id,
        skuCode: s.skuCode,
        label: `${s.brand} · ${s.name} (${s.flavor} ${s.weightGrams}g)`,
        stockDisponible: s.stockDisponible,
        threshold: s.minStock > 0 ? s.minStock : globalMin,
        restockCost12CLP: 12 * s.unitCostCLP,
      }));

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const expiringAlerts = activeSkus
      .map((s) => {
        const expMs = new Date(`${s.expiresAt}T00:00:00`).getTime();
        const daysLeft = Math.round((expMs - todayStart.getTime()) / 86400000);
        return { s, daysLeft };
      })
      .filter(({ daysLeft }) => !Number.isNaN(daysLeft) && daysLeft <= alertDays)
      .sort((a, b) => a.daysLeft - b.daysLeft)
      .map(({ s, daysLeft }) => ({
        id: s.id,
        skuCode: s.skuCode,
        label: `${s.brand} · ${s.name} (${s.flavor} ${s.weightGrams}g)`,
        expiresAt: s.expiresAt,
        daysLeft,
        stockFisico: s.stockFisico,
        capitalAtRiskCLP: s.stockFisico * s.unitCostCLP,
      }));

    const toDateKey = (dt: Date) => {
      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, '0');
      const d = String(dt.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    };

    const sales7dMap = new Map<
      string,
      {
        date: string;
        label: string;
        onlineCLP: number;
        feriaCLP: number;
        posCLP: number;
        totalCLP: number;
        operationsCount: number;
      }
    >();
    const baseToday = new Date();
    baseToday.setHours(0, 0, 0, 0);
    for (let offset = 6; offset >= 0; offset -= 1) {
      const d = new Date(baseToday);
      d.setDate(baseToday.getDate() - offset);
      const key = toDateKey(d);
      const shortDay = d
        .toLocaleDateString('es-CL', { weekday: 'short', day: 'numeric' })
        .replace('.', '');
      sales7dMap.set(key, {
        date: key,
        label: offset === 0 ? 'Hoy' : shortDay.charAt(0).toUpperCase() + shortDay.slice(1),
        onlineCLP: 0,
        feriaCLP: 0,
        posCLP: 0,
        totalCLP: 0,
        operationsCount: 0,
      });
    }

    for (const o of orderRows) {
      if (o.status !== 'pagado' && o.status !== 'despachado') continue;
      const dt = new Date(o.paidAt || o.createdAt);
      if (Number.isNaN(dt.getTime())) continue;
      const bucket = sales7dMap.get(toDateKey(dt));
      if (!bucket) continue;
      const productRevenue = Math.max(0, o.totalCLP - (o.shippingCostCLP || 0));
      bucket.onlineCLP += productRevenue;
      bucket.totalCLP += productRevenue;
      bucket.operationsCount += 1;
    }

    for (const sess of feriaRows) {
      if (sess.status !== 'cerrada') continue;
      const rawDate = sess.sessionDate || sess.closedAt || sess.openedAt;
      const key =
        /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
          ? rawDate
          : (() => {
              const dt = new Date(rawDate);
              return Number.isNaN(dt.getTime()) ? '' : toDateKey(dt);
            })();
      const bucket = sales7dMap.get(key);
      if (!bucket) continue;
      const rev = Math.max(0, sess.estimatedRevenueCLP || 0);
      bucket.feriaCLP += rev;
      bucket.totalCLP += rev;
      bucket.operationsCount += 1;
    }

    for (const sale of posRows) {
      if (sale.status !== 'completada') continue;
      const dt = new Date(sale.createdAt);
      if (Number.isNaN(dt.getTime())) continue;
      const bucket = sales7dMap.get(toDateKey(dt));
      if (!bucket) continue;
      bucket.posCLP += sale.totalCLP;
      bucket.totalCLP += sale.totalCLP;
      bucket.operationsCount += 1;
    }

    const salesHistory7d = Array.from(sales7dMap.values());

    // Resumen ejecutivo de alto nivel (mes calendario actual + pedidos activos)
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    const monthStartMs = monthStart.getTime();
    let monthlyOnlineCLP = 0;
    let monthlyOnlineCOGSCLP = 0;
    let monthlyOrdersCount = 0;
    let activeOrdersCount = 0;
    let pendingPaymentOrdersCount = 0;
    let readyToDispatchOrdersCount = 0;

    for (const o of orderRows) {
      if (o.status === 'pendiente_pago') {
        activeOrdersCount += 1;
        pendingPaymentOrdersCount += 1;
      } else if (o.status === 'pagado') {
        activeOrdersCount += 1;
        readyToDispatchOrdersCount += 1;
      }

      if (o.status !== 'pagado' && o.status !== 'despachado') continue;
      const ts = new Date(o.paidAt || o.createdAt).getTime();
      if (Number.isNaN(ts) || ts < monthStartMs) continue;
      monthlyOrdersCount += 1;
      monthlyOnlineCLP += Math.max(0, o.totalCLP - (o.shippingCostCLP || 0));
      for (const alloc of o.skuAllocations) {
        const unitCost = alloc.unitCostCLP || skuMap.get(alloc.skuId)?.unitCostCLP || 0;
        monthlyOnlineCOGSCLP += alloc.qty * unitCost;
      }
    }

    let monthlyFeriaCLP = 0;
    let monthlyFeriaCOGSCLP = 0;
    let monthlyFeriaCount = 0;

    for (const sess of feriaRows) {
      if (sess.status !== 'cerrada') continue;
      const rawDate = sess.sessionDate || sess.closedAt || sess.openedAt;
      const ts = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
        ? new Date(`${rawDate}T12:00:00`).getTime()
        : new Date(rawDate).getTime();
      if (Number.isNaN(ts) || ts < monthStartMs) continue;
      monthlyFeriaCount += 1;
      monthlyFeriaCLP += Math.max(0, sess.estimatedRevenueCLP || 0);
      for (const item of sess.items) {
        const sold = item.soldQty ?? 0;
        const unitCost = item.unitCostCLP || skuMap.get(item.skuId)?.unitCostCLP || 0;
        monthlyFeriaCOGSCLP += sold * unitCost;
      }
    }

    let monthlyPosCLP = 0;
    let monthlyPosCOGSCLP = 0;
    let monthlyPosCount = 0;

    for (const sale of posRows) {
      if (sale.status !== 'completada') continue;
      const ts = new Date(sale.createdAt).getTime();
      if (Number.isNaN(ts) || ts < monthStartMs) continue;
      monthlyPosCount += 1;
      monthlyPosCLP += sale.totalCLP;
      for (const alloc of sale.skuAllocations) {
        const unitCost = alloc.unitCostCLP || skuMap.get(alloc.skuId)?.unitCostCLP || 0;
        monthlyPosCOGSCLP += alloc.qty * unitCost;
      }
    }

    const monthlySalesTotalCLP = monthlyOnlineCLP + monthlyFeriaCLP + monthlyPosCLP;
    const monthlyTotalCOGSCLP = monthlyOnlineCOGSCLP + monthlyFeriaCOGSCLP + monthlyPosCOGSCLP;
    const currentMarginSource: 'real' | 'proyectado' =
      monthlySalesTotalCLP > 0 ? 'real' : 'proyectado';
    const currentAverageMarginPct =
      monthlySalesTotalCLP > 0
        ? ((monthlySalesTotalCLP - monthlyTotalCOGSCLP) * 100) / monthlySalesTotalCLP
        : projectedMarginPct;

    return {
      capitalCostCLP,
      potentialRetailCLP,
      projectedGrossProfitCLP,
      projectedMarginPct,
      byBrand,
      bySKU,
      onlineChannel: {
        revenueCLP: onlineRevenueCLP,
        cogsCLP: onlineCOGSCLP,
        netMarginCLP: onlineRevenueCLP - onlineCOGSCLP,
        marginPct: onlineRevenueCLP > 0 ? ((onlineRevenueCLP - onlineCOGSCLP) * 100) / onlineRevenueCLP : 0,
        count: onlineOrderCount,
      },
      feriaChannel: {
        revenueCLP: feriaRevenueCLP,
        cogsCLP: feriaCOGSCLP,
        netMarginCLP: feriaRevenueCLP - feriaCOGSCLP,
        marginPct: feriaRevenueCLP > 0 ? ((feriaRevenueCLP - feriaCOGSCLP) * 100) / feriaRevenueCLP : 0,
        count: feriaSessionCount,
      },
      posChannel: {
        revenueCLP: posRevenueCLP,
        cogsCLP: posCOGSCLP,
        netMarginCLP: posRevenueCLP - posCOGSCLP,
        marginPct: posRevenueCLP > 0 ? ((posRevenueCLP - posCOGSCLP) * 100) / posRevenueCLP : 0,
        count: posSaleCount,
      },
      salesHistory7d,
      monthlySalesTotalCLP,
      monthlyOrdersCount,
      monthlyFeriaCount,
      monthlyPosCount,
      currentAverageMarginPct,
      currentMarginSource,
      activeOrdersCount,
      pendingPaymentOrdersCount,
      readyToDispatchOrdersCount,
      topSelling: salesRanking.slice(0, 6),
      lowRotationSKUs,
      criticalStockAlerts,
      expiringAlerts,
    };
}

export async function getDashboardMetrics(params: { range: string; from: string; to: string }) {
  await ensureDatabaseSeeded();
  try {
    const [skuRows, orderRows, feriaRows, posRows, settings] = await Promise.all([
      db.select().from(skus).where(eq(skus.active, true)),
      db.select().from(orders),
      db.select().from(feriaSessions),
      db.select().from(posSales),
      getSettings(),
    ]);
    return computeDashboardMetricsFromSnapshot({
      skuRows,
      orderRows: orderRows.map(mapOrderRow),
      feriaRows: feriaRows.map((s) => ({
        id: s.id,
        location: s.location,
        sessionDate: s.sessionDate,
        status: s.status as 'abierta' | 'cerrada',
        openedBy: s.openedBy,
        closedBy: s.closedBy ?? undefined,
        estimatedRevenueCLP: s.estimatedRevenueCLP,
        notes: s.notes,
        openedAt: s.openedAt,
        closedAt: s.closedAt ?? undefined,
        items: s.items,
      })),
      posRows: posRows.map(mapPOSSaleRow),
      settings,
      params,
    });
  } catch (error) {
    console.error('Database query failed (getDashboardMetrics):', error);
    throw new Error('No se pudieron calcular las métricas.', { cause: error });
  }
}

export async function getBootstrapData() {
  await ensureDatabaseSeeded();
  try {
    const [skuRows, packRows, ruleRows, orderRows, feriaRows, posRows, movementRows, settingsRows] =
      await Promise.all([
        db
          .select()
          .from(skus)
          .where(eq(skus.active, true))
          .orderBy(asc(skus.brand), asc(skus.name), asc(skus.flavor)),
        db.select().from(packs).where(eq(packs.active, true)).orderBy(desc(packs.createdAt)),
        db.select().from(packRules),
        db.select().from(orders).orderBy(desc(orders.createdAt)),
        db.select().from(feriaSessions).orderBy(desc(feriaSessions.openedAt)),
        db.select().from(posSales).orderBy(desc(posSales.createdAt)).limit(150),
        db.select().from(stockMovements).orderBy(desc(stockMovements.createdAt)).limit(150),
        db.select().from(systemSettings).where(eq(systemSettings.id, 1)),
      ]);

    const settingsRow = settingsRows[0];
    const settings: SystemSettings = settingsRow
      ? {
          reserveExpirationMinutes: settingsRow.reserveExpirationMinutes,
          globalMinStockThreshold: settingsRow.globalMinStockThreshold,
          expirationAlertDays: settingsRow.expirationAlertDays,
          targetMarginPct: settingsRow.targetMarginPct,
          defaultShippingCostCLP: settingsRow.defaultShippingCostCLP,
          sessionDurationHours: settingsRow.sessionDurationHours,
        }
      : defaultSystemSettings();
    cachedSettings = { value: settings, expiresAtMs: Date.now() + SETTINGS_CACHE_TTL_MS };

    const rulesByPack = new Map<string, PackRuleRecord[]>();
    for (const r of ruleRows) {
      const arr = rulesByPack.get(r.packId) || [];
      arr.push(mapPackRuleRow(r));
      rulesByPack.set(r.packId, arr);
    }

    const packRecords: PackRecord[] = packRows.map((p) => ({
      id: p.id,
      packCode: p.packCode,
      name: p.name,
      description: p.description,
      salePriceCLP: p.salePriceCLP,
      active: p.active,
      createdAt: p.createdAt,
      rules: rulesByPack.get(p.id) || [],
    }));

    const mappedOrders = orderRows.map(mapOrderRow);
    const mappedPosSales = posRows.map(mapPOSSaleRow);
    const mappedFeria: FeriaSessionRecord[] = feriaRows.map((s) => ({
      id: s.id,
      location: s.location,
      sessionDate: s.sessionDate,
      status: s.status as 'abierta' | 'cerrada',
      openedBy: s.openedBy,
      closedBy: s.closedBy ?? undefined,
      estimatedRevenueCLP: s.estimatedRevenueCLP,
      notes: s.notes,
      openedAt: s.openedAt,
      closedAt: s.closedAt ?? undefined,
      items: s.items,
    }));

    const dashboardMetrics = computeDashboardMetricsFromSnapshot({
      skuRows,
      orderRows: mappedOrders,
      feriaRows: mappedFeria,
      posRows: mappedPosSales,
      settings,
      params: { range: 'month', from: '', to: '' },
    });

    return {
      skus: skuRows.map(toSKUView),
      packs: packRecords.map((p) => toPackView(p, skuRows)),
      orders: mappedOrders,
      feriaSessions: mappedFeria,
      posSales: mappedPosSales,
      movements: movementRows.map((m) => ({
        id: m.id,
        skuId: m.skuId,
        skuName: m.skuName,
        movementType: m.movementType as StockMovementRecord['movementType'],
        deltaFisico: m.deltaFisico,
        deltaOnline: m.deltaOnline,
        deltaFeria: m.deltaFeria,
        referenceId: m.referenceId ?? undefined,
        actorEmail: m.actorEmail,
        note: m.note,
        createdAt: m.createdAt,
      })),
      settings,
      dashboardMetrics,
    };
  } catch (error) {
    console.error('Database query failed (getBootstrapData):', error);
    throw new Error('No se pudieron cargar los datos de la bodega.', { cause: error });
  }
}
