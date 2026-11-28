import React, { useMemo, useState } from 'react';
import {
  Bot,
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  Minus,
  PackageCheck,
  Plus,
  ShoppingCart,
  Trash2,
  Truck,
  X,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatCLP, formatDateTime, formatShortDate } from '../lib/format';
import type { Order, OrderChannel, OrderStatus, Pack, SKU, SystemSettings } from '../types';

interface OrdersViewProps {
  orders: Order[];
  skus: SKU[];
  packs: Pack[];
  settings: SystemSettings;
  onRefresh: () => Promise<void>;
}

interface CartLineDraft {
  uid: string;
  itemType: 'pack' | 'sku';
  packId?: string;
  skuId?: string;
  label: string;
  quantity: number;
  unitPriceCLP: number;
  autoFill?: boolean;
  selections?: Array<{ ruleId: string; skuId: string; quantity: number }>;
  selectionSummary?: string;
}

const STATUS_LABEL: Record<OrderStatus, string> = {
  pendiente_pago: 'Pendiente pago (Reservado)',
  pagado: 'Pagado · Hoja de Armado',
  despachado: 'Despachado',
  cancelado: 'Cancelado',
};

const STATUS_STYLE: Record<OrderStatus, string> = {
  pendiente_pago: 'text-amber-700',
  pagado: 'text-emerald-700',
  despachado: 'text-slate-700',
  cancelado: 'text-red-700',
};

const CHANNEL_LABEL: Record<OrderChannel, string> = {
  whatsapp_bot: 'Bot WhatsApp IA',
  tiktok_live: 'TikTok Live',
  instagram: 'Instagram DM',
  manual: 'Ingreso Manual',
};

export const OrdersView: React.FC<OrdersViewProps> = ({
  orders,
  skus,
  packs,
  settings,
  onRefresh,
}) => {
  const [statusFilter, setStatusFilter] = useState<'all' | OrderStatus>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedOrderId, setCopiedOrderId] = useState<string | null>(null);

  // Modal Nueva Reserva (Carrito multi-ítem + Envío + Descuento + FEFO)
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('+56 9 ');
  const [shippingRegion, setShippingRegion] = useState('RM Santiago');
  const [shippingAddress, setShippingAddress] = useState('');
  const [shippingCostCLP, setShippingCostCLP] = useState(settings.defaultShippingCostCLP);
  const [discountCLP, setDiscountCLP] = useState(0);
  const [orderNotes, setOrderNotes] = useState('');
  const [channel, setChannel] = useState<OrderChannel>('tiktok_live');

  const [cartItems, setCartItems] = useState<CartLineDraft[]>([]);
  const [selectedType, setSelectedType] = useState<'pack' | 'sku'>('pack');
  const [selectedId, setSelectedId] = useState<string>(packs[0]?.id || skus[0]?.id || '');
  const [quantity, setQuantity] = useState(1);
  const [autoFill, setAutoFill] = useState(true);
  const [slotCounts, setSlotCounts] = useState<Record<string, number>>({});
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Simulador Bot WhatsApp
  const [showBotDrawer, setShowBotDrawer] = useState(false);
  const [botLog, setBotLog] = useState<string>('');
  const [botLoading, setBotLoading] = useState(false);

  const selectedPack = useMemo(
    () => (selectedType === 'pack' ? packs.find((p) => p.id === selectedId) || null : null),
    [selectedType, selectedId, packs]
  );

  const hasFlexibleRules = useMemo(
    () => Boolean(selectedPack?.resolvedRules.some((r) => r.ruleType !== 'sku')),
    [selectedPack]
  );

  const counts = useMemo(() => {
    return {
      all: orders.length,
      pendiente_pago: orders.filter((o) => o.status === 'pendiente_pago').length,
      pagado: orders.filter((o) => o.status === 'pagado').length,
      despachado: orders.filter((o) => o.status === 'despachado').length,
      cancelado: orders.filter((o) => o.status === 'cancelado').length,
    };
  }, [orders]);

  const filtered = useMemo(() => {
    if (statusFilter === 'all') return orders;
    return orders.filter((o) => o.status === statusFilter);
  }, [orders, statusFilter]);

  const cartSubtotal = useMemo(
    () => cartItems.reduce((acc, item) => acc + item.unitPriceCLP * item.quantity, 0),
    [cartItems]
  );
  const cartTotal = Math.max(0, cartSubtotal + shippingCostCLP - discountCLP);

  const runOrderAction = async (orderId: string, endpoint: string, body?: object) => {
    setBusyId(orderId);
    setActionError(null);
    try {
      await apiRequest(`/api/orders/${orderId}/${endpoint}`, {
        method: 'POST',
        body: body ? JSON.stringify(body) : JSON.stringify({}),
      });
      await onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Error ejecutando acción');
    } finally {
      setBusyId(null);
    }
  };

  const handleTogglePicking = async (order: Order, pickKey: string, checked: boolean) => {
    const nextPicked = { ...(order.pickedLines || {}) };
    if (checked) {
      nextPicked[pickKey] = true;
    } else {
      delete nextPicked[pickKey];
    }
    try {
      await apiRequest(`/api/orders/${order.id}/picking`, {
        method: 'PATCH',
        body: JSON.stringify({ pickedLines: nextPicked }),
      });
      await onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'No se pudo guardar el armado');
    }
  };

  const handleCopyWhatsAppSummary = async (order: Order) => {
    const lines: string[] = [
      `*La Bodeguita de la Melivilu — Pedido ${order.orderNumber}*`,
      `Cliente: ${order.customerName} (${order.customerPhone})`,
      `Destino: ${order.shippingRegion}${order.shippingAddress ? ` · ${order.shippingAddress}` : ''}`,
      '',
      '*Detalle:*',
    ];
    for (const it of order.items) {
      lines.push(`• ${it.quantity}× ${it.itemName} (${formatCLP(it.unitPriceCLP * it.quantity)})`);
      if (it.selections && it.selections.length > 0) {
        for (const sel of it.selections) {
          lines.push(`   - ${sel.quantity}× ${sel.brand} ${sel.name} ${sel.flavor} ${sel.weightGrams}g`);
        }
      }
    }
    if (order.shippingCostCLP > 0) {
      lines.push(`Envío: ${formatCLP(order.shippingCostCLP)}`);
    }
    if (order.discountCLP > 0) {
      lines.push(`Descuento: -${formatCLP(order.discountCLP)}`);
    }
    lines.push(`*Total: ${formatCLP(order.totalCLP)}*`);
    if (order.status === 'pendiente_pago') {
      lines.push('Estado: Reserva temporal activa (pendiente de transferencia).');
    }
    await navigator.clipboard.writeText(lines.join('\n'));
    setCopiedOrderId(order.id);
    setTimeout(() => setCopiedOrderId(null), 2000);
  };

  const buildCurrentDraftItem = (): CartLineDraft | null => {
    if (selectedType === 'sku') {
      const sku = skus.find((s) => s.id === selectedId);
      if (!sku) return null;
      return {
        uid: `draft-${Date.now()}-${Math.random()}`,
        itemType: 'sku',
        skuId: sku.id,
        label: `${sku.brand} ${sku.name} · ${sku.flavor} ${sku.weightGrams}g`,
        quantity,
        unitPriceCLP: sku.salePriceCLP,
      };
    }

    if (!selectedPack) return null;
    if (!hasFlexibleRules || autoFill) {
      return {
        uid: `draft-${Date.now()}-${Math.random()}`,
        itemType: 'pack',
        packId: selectedPack.id,
        label: selectedPack.name,
        quantity,
        unitPriceCLP: selectedPack.salePriceCLP,
        autoFill: true,
        selectionSummary: hasFlexibleRules ? 'Surtido automático FEFO' : 'Sabores fijos',
      };
    }

    const selections: Array<{ ruleId: string; skuId: string; quantity: number }> = [];
    const summaryParts: string[] = [];
    for (const rule of selectedPack.resolvedRules) {
      if (rule.ruleType === 'sku' && rule.skuId) {
        const qty = rule.requiredQty * quantity;
        selections.push({ ruleId: rule.id, skuId: rule.skuId, quantity: qty });
        summaryParts.push(`${qty}× ${rule.matchValue}`);
      } else {
        let sum = 0;
        for (const sku of rule.matchingSkus) {
          const key = `${rule.id}:${sku.skuId}`;
          const qty = slotCounts[key] || 0;
          if (qty > 0) {
            sum += qty;
            selections.push({ ruleId: rule.id, skuId: sku.skuId, quantity: qty });
            summaryParts.push(`${qty}× ${sku.flavor} ${sku.weightGrams}g`);
          }
        }
        if (sum !== rule.requiredQty * quantity) {
          setCreateError(
            `La cuota "${rule.matchValue}" requiere exactamente ${rule.requiredQty * quantity} unidades (llevas ${sum}).`
          );
          return null;
        }
      }
    }

    return {
      uid: `draft-${Date.now()}-${Math.random()}`,
      itemType: 'pack',
      packId: selectedPack.id,
      label: selectedPack.name,
      quantity,
      unitPriceCLP: selectedPack.salePriceCLP,
      autoFill: false,
      selections,
      selectionSummary: summaryParts.join(' · '),
    };
  };

  const handleAddToCart = () => {
    setCreateError(null);
    const draft = buildCurrentDraftItem();
    if (!draft) return;
    setCartItems((prev) => [...prev, draft]);
    setQuantity(1);
    setSlotCounts({});
  };

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);

    let itemsToSubmit = cartItems;
    if (itemsToSubmit.length === 0) {
      const single = buildCurrentDraftItem();
      if (!single) return;
      itemsToSubmit = [single];
    }

    setCreating(true);
    try {
      await apiRequest('/api/v1/orders/reserve', {
        method: 'POST',
        body: JSON.stringify({
          channel,
          customerName,
          customerPhone,
          shippingRegion,
          shippingAddress,
          shippingCostCLP,
          discountCLP,
          notes: orderNotes,
          reserveMinutes: settings.reserveExpirationMinutes,
          items: itemsToSubmit.map((it) =>
            it.itemType === 'sku'
              ? { itemType: 'sku', skuId: it.skuId, quantity: it.quantity }
              : {
                  itemType: 'pack',
                  packId: it.packId,
                  quantity: it.quantity,
                  autoFill: it.autoFill,
                  selections: it.selections,
                }
          ),
        }),
      });
      setShowCreateModal(false);
      setCustomerName('');
      setShippingAddress('');
      setOrderNotes('');
      setCartItems([]);
      setQuantity(1);
      setSlotCounts({});
      setDiscountCLP(0);
      await onRefresh();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'No se pudo reservar el stock');
    } finally {
      setCreating(false);
    }
  };

  const testBotCatalog = async () => {
    setBotLoading(true);
    try {
      const res = await apiRequest('/api/bot/catalog');
      setBotLog(`GET /api/bot/catalog -> 200 OK\n${JSON.stringify(res, null, 2)}`);
    } catch (err) {
      setBotLog(`Error: ${err instanceof Error ? err.message : 'desconocido'}`);
    } finally {
      setBotLoading(false);
    }
  };

  const testBotReserveFEFO = async () => {
    const configPack =
      packs.find((p) => p.resolvedRules.some((r) => r.ruleType !== 'sku') && p.packsDisponibles > 0) ||
      packs.find((p) => p.packsDisponibles > 0);
    if (!configPack) {
      setBotLog('Sin stock disponible para armar el pack.');
      return;
    }
    setBotLoading(true);
    try {
      const payload = {
        channel: 'whatsapp_bot',
        customerName: 'Cliente Prueba Bot FEFO',
        customerPhone: '+56 9 5555 1234',
        shippingRegion: 'Coquimbo (La Serena)',
        shippingAddress: 'Av. del Mar 2200',
        shippingCostCLP: settings.defaultShippingCostCLP,
        reserveMinutes: settings.reserveExpirationMinutes,
        items: [
          {
            itemType: 'pack',
            packId: configPack.id,
            quantity: 1,
            autoFill: true,
          },
        ],
      };
      const res = await apiRequest('/api/v1/orders/reserve', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setBotLog(
        `POST /api/v1/orders/reserve (autoFill: true FEFO) -> 201 Created\nPayload:\n${JSON.stringify(
          payload,
          null,
          2
        )}\n\nRespuesta con sabores y gramajes asignados por vencimiento más próximo:\n${JSON.stringify(res, null, 2)}`
      );
      await onRefresh();
    } catch (err) {
      setBotLog(`POST /api/v1/orders/reserve -> 409 Conflict\n${err instanceof Error ? err.message : 'Error'}`);
    } finally {
      setBotLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Cabecera y Filtros */}
      <div className="flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div className="flex items-center gap-1 overflow-x-auto rounded-lg bg-slate-100 p-1">
          {(
            [
              ['all', `Todos (${counts.all})`],
              ['pendiente_pago', `Pendiente pago (${counts.pendiente_pago})`],
              ['pagado', `Por armar (${counts.pagado})`],
              ['despachado', `Despachado (${counts.despachado})`],
              ['cancelado', `Cancelado (${counts.cancelado})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setStatusFilter(key)}
              className={`min-h-[38px] rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                statusFilter === key
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowBotDrawer(true)}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
          >
            <Bot className="h-4 w-4 text-emerald-600" />
            <span>Simular Bot API</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setSelectedType(packs.length > 0 ? 'pack' : 'sku');
              setSelectedId(packs[0]?.id || skus[0]?.id || '');
              setShippingCostCLP(settings.defaultShippingCostCLP);
              setDiscountCLP(0);
              setCartItems([]);
              setAutoFill(true);
              setSlotCounts({});
              setCreateError(null);
              setShowCreateModal(true);
            }}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            <span>Nueva Reserva</span>
          </button>
        </div>
      </div>

      {actionError && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {actionError}
        </div>
      )}

      {/* Lista de Pedidos + Hoja de Armado (Picking List Persistente) */}
      {filtered.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-12 text-center">
          <p className="text-sm font-medium text-slate-700">No hay pedidos en este estado.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {filtered.map((order) => {
            const isPaidPicking = order.status === 'pagado';
            const pickedMap = order.pickedLines || {};

            return (
              <article
                key={order.id}
                className={`rounded-xl border bg-white p-4 sm:p-5 ${
                  isPaidPicking ? 'border-emerald-300' : 'border-slate-200'
                }`}
              >
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <div className="flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono font-semibold text-slate-900">
                        {order.orderNumber}
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className={`font-semibold ${STATUS_STYLE[order.status]}`}>
                        {STATUS_LABEL[order.status]}
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className="text-slate-600">{CHANNEL_LABEL[order.channel]}</span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className="text-slate-500 tabular-nums">{formatDateTime(order.createdAt)}</span>
                    </div>

                    <h3 className="text-base font-semibold text-slate-900">
                      {order.customerName}
                      <span className="ml-2 font-mono text-xs font-normal text-slate-500">
                        {order.customerPhone}
                      </span>
                    </h3>

                    <p className="text-xs text-slate-600">
                      {order.shippingRegion}
                      {order.shippingAddress ? ` — ${order.shippingAddress}` : ''}
                      {order.paymentProofRef && (
                        <>
                          <span className="mx-1.5 text-slate-300" aria-hidden="true">·</span>
                          <span className="font-mono font-medium text-emerald-700">
                            Comprobante: {order.paymentProofRef}
                          </span>
                        </>
                      )}
                    </p>

                    {order.notes && <p className="text-xs text-slate-500">{order.notes}</p>}

                    {/* Hoja de Armado (Picking List) */}
                    <div className="mt-3 space-y-3 border-t border-slate-100 pt-3">
                      {order.items.map((it) => {
                        const hasSelections = Boolean(it.selections && it.selections.length > 0);
                        return (
                          <div key={it.id} className="space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                              <div className="font-semibold text-slate-900">
                                <span className="font-mono text-emerald-700 tabular-nums">{it.quantity}×</span>{' '}
                                {it.itemName}
                                {it.itemType === 'pack' && (
                                  <span className="ml-2 text-xs font-normal text-slate-500">
                                    {it.autoFill ? '(Surtido FEFO)' : '(Sabores y gramajes confirmados)'}
                                  </span>
                                )}
                              </div>
                              <span className="font-mono text-xs text-slate-500 tabular-nums">
                                {formatCLP(it.unitPriceCLP * it.quantity)}
                              </span>
                            </div>

                            {hasSelections && (
                              <div className="rounded-lg bg-slate-50 p-3">
                                <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-slate-600">
                                  <ClipboardList className="h-3.5 w-3.5 text-slate-500" />
                                  <span>Hoja de armado — Marca · Sabor · Gramaje · Cantidad:</span>
                                </div>
                                <ul className="space-y-1.5">
                                  {it.selections!.map((sel) => {
                                    const pickKey = `${it.id}:${sel.skuId}`;
                                    const checked = Boolean(pickedMap[pickKey]);
                                    return (
                                      <li key={sel.id}>
                                        <label className="flex min-h-[40px] cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1 text-xs hover:bg-white">
                                          <span className="flex items-center gap-2.5">
                                            {isPaidPicking && (
                                              <input
                                                type="checkbox"
                                                checked={checked}
                                                onChange={(e) =>
                                                  void handleTogglePicking(order, pickKey, e.target.checked)
                                                }
                                                className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
                                              />
                                            )}
                                            <span className="font-mono font-bold text-slate-900 tabular-nums">
                                              {sel.quantity}×
                                            </span>
                                            <span className={checked ? 'text-slate-400 line-through' : 'text-slate-800'}>
                                              <strong>{sel.brand}</strong> {sel.name} · {sel.flavor} ·{' '}
                                              <span className="font-mono font-medium">{sel.weightGrams}g</span>
                                            </span>
                                          </span>
                                          <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                                            {sel.skuCode} · vence {formatShortDate(sel.expiresAt)}
                                          </span>
                                        </label>
                                      </li>
                                    );
                                  })}
                                </ul>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex flex-col items-stretch justify-between gap-3 border-t border-slate-100 pt-3 lg:w-56 lg:items-end lg:border-t-0 lg:pt-0">
                    <div className="space-y-0.5 text-left lg:text-right">
                      {order.shippingCostCLP > 0 && (
                        <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                          Envío: {formatCLP(order.shippingCostCLP)}
                        </div>
                      )}
                      {order.discountCLP > 0 && (
                        <div className="font-mono text-[11px] text-emerald-700 tabular-nums">
                          Descuento: -{formatCLP(order.discountCLP)}
                        </div>
                      )}
                      <div className="text-xs text-slate-500">Total pedido</div>
                      <div className="font-mono text-lg font-bold text-slate-900 tabular-nums">
                        {formatCLP(order.totalCLP)}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 lg:justify-end">
                      <button
                        type="button"
                        onClick={() => void handleCopyWhatsAppSummary(order)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        {copiedOrderId === order.id ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5 text-slate-500" />
                        )}
                        <span>{copiedOrderId === order.id ? 'Copiado' : 'Copiar WhatsApp'}</span>
                      </button>

                      {order.status === 'pendiente_pago' && (
                        <>
                          <button
                            type="button"
                            disabled={busyId === order.id}
                            onClick={() =>
                              void runOrderAction(order.id, 'confirm-payment', {
                                paymentProofRef: order.paymentProofRef || 'VALIDADO-OPERADORA',
                              })
                            }
                            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                          >
                            <CheckCircle2 className="h-4 w-4" />
                            <span>Confirmar Pago</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyId === order.id}
                            onClick={() => void runOrderAction(order.id, 'cancel')}
                            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
                          >
                            <XCircle className="h-4 w-4" />
                            <span>Liberar Reserva</span>
                          </button>
                        </>
                      )}

                      {order.status === 'pagado' && (
                        <>
                          <button
                            type="button"
                            disabled={busyId === order.id}
                            onClick={() => void runOrderAction(order.id, 'dispatch')}
                            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
                          >
                            <Truck className="h-4 w-4" />
                            <span>Marcar Despachado</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyId === order.id}
                            onClick={() => void runOrderAction(order.id, 'cancel')}
                            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                          >
                            <span>Anular</span>
                          </button>
                        </>
                      )}

                      {order.status === 'despachado' && (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                          <PackageCheck className="h-4 w-4" />
                          <span>Despachado {formatDateTime(order.dispatchedAt)}</span>
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Modal Nueva Reserva Multi-Ítem */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Nueva reserva online (Carrito)</h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Agrega uno o varios packs y productos sueltos. Expira automáticamente en {settings.reserveExpirationMinutes} min si no se confirma el pago.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateOrder} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Canal de venta</label>
                  <select
                    value={channel}
                    onChange={(e) => setChannel(e.target.value as OrderChannel)}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                  >
                    <option value="tiktok_live">TikTok Live</option>
                    <option value="whatsapp_bot">Bot WhatsApp</option>
                    <option value="instagram">Instagram</option>
                    <option value="manual">Manual</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Región destino</label>
                  <input
                    type="text"
                    required
                    value={shippingRegion}
                    onChange={(e) => setShippingRegion(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Nombre cliente</label>
                  <input
                    type="text"
                    required
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Teléfono WhatsApp</label>
                  <input
                    type="text"
                    required
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 font-mono text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700">Dirección o Sucursal Starken / Blue</label>
                  <input
                    type="text"
                    value={shippingAddress}
                    onChange={(e) => setShippingAddress(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between">
                    <label className="block text-xs font-medium text-slate-700">Envío (CLP)</label>
                    <button
                      type="button"
                      onClick={() => setShippingCostCLP(0)}
                      className="text-[11px] font-medium text-emerald-700 hover:underline"
                    >
                      Retiro $0
                    </button>
                  </div>
                  <input
                    type="number"
                    min={0}
                    step={100}
                    value={shippingCostCLP}
                    onChange={(e) => setShippingCostCLP(Math.max(0, Number(e.target.value) || 0))}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 font-mono text-sm"
                  />
                </div>
              </div>

              {/* Constructor de ítem para agregar al carrito */}
              <div className="space-y-3 rounded-lg bg-slate-50 p-3.5">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Tipo</label>
                    <select
                      value={selectedType}
                      onChange={(e) => {
                        const nextType = e.target.value as 'pack' | 'sku';
                        setSelectedType(nextType);
                        setSelectedId(nextType === 'pack' ? packs[0]?.id || '' : skus[0]?.id || '');
                        setSlotCounts({});
                      }}
                      className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm"
                    >
                      <option value="pack">Pack</option>
                      <option value="sku">SKU suelto</option>
                    </select>
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700">Producto / Pack</label>
                    <select
                      value={selectedId}
                      onChange={(e) => {
                        setSelectedId(e.target.value);
                        setSlotCounts({});
                      }}
                      className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm"
                    >
                      {selectedType === 'pack'
                        ? packs.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({p.packsDisponibles} disp · {formatCLP(p.salePriceCLP)})
                            </option>
                          ))
                        : skus.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.brand} {s.name} · {s.flavor} {s.weightGrams}g ({s.stockDisponible} disp · {formatCLP(s.salePriceCLP)})
                            </option>
                          ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700">Cantidad</label>
                    <input
                      type="number"
                      min={1}
                      required
                      value={quantity}
                      onChange={(e) => setQuantity(Math.max(1, Number(e.target.value)))}
                      className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm"
                    />
                  </div>
                </div>

                {/* Reglas del Pack seleccionado */}
                {selectedPack && (
                  <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-3.5">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <span className="text-xs font-semibold text-slate-900">
                        Composición y Sabores del Pack
                      </span>
                      {hasFlexibleRules && (
                        <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                          <button
                            type="button"
                            onClick={() => setAutoFill(true)}
                            className={`min-h-[36px] rounded-md px-3 text-xs font-medium ${
                              autoFill ? 'bg-white text-emerald-700 shadow-xs' : 'text-slate-600'
                            }`}
                          >
                            Surtido Automático FEFO
                          </button>
                          <button
                            type="button"
                            onClick={() => setAutoFill(false)}
                            className={`min-h-[36px] rounded-md px-3 text-xs font-medium ${
                              !autoFill ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                            }`}
                          >
                            Elegir Sabores
                          </button>
                        </div>
                      )}
                    </div>

                    {selectedPack.resolvedRules.some((r) => r.ruleType === 'sku') && (
                      <div className="space-y-1 rounded-md bg-slate-50 p-2.5 text-xs">
                        <div className="font-semibold text-slate-600">Componentes fijos incluidos:</div>
                        {selectedPack.resolvedRules
                          .filter((r) => r.ruleType === 'sku')
                          .map((rule) => {
                            const s = rule.matchingSkus[0];
                            return (
                              <div key={rule.id} className="flex items-center justify-between">
                                <span className="text-slate-800">
                                  <strong className="font-mono">{rule.requiredQty * quantity}×</strong>{' '}
                                  {s
                                    ? `${s.brand} ${s.name} · ${s.flavor} ${s.weightGrams}g`
                                    : rule.matchValue}
                                </span>
                                <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                                  {rule.totalAvailablePool} disp.
                                </span>
                              </div>
                            );
                          })}
                      </div>
                    )}

                    {hasFlexibleRules && autoFill && (
                      <p className="text-xs text-slate-600">
                        Las cuotas por marca/categoría se asignarán automáticamente priorizando la fecha de vencimiento más próxima (FEFO).
                      </p>
                    )}

                    {hasFlexibleRules && !autoFill && (
                      <div className="space-y-4">
                        {selectedPack.resolvedRules
                          .filter((r) => r.ruleType !== 'sku')
                          .map((rule) => {
                            const requiredTotal = rule.requiredQty * quantity;
                            const currentSum = rule.matchingSkus.reduce(
                              (acc, s) => acc + (slotCounts[`${rule.id}:${s.skuId}`] || 0),
                              0
                            );
                            return (
                              <div
                                key={rule.id}
                                className="space-y-2 border-t border-slate-100 pt-3 first:border-t-0 first:pt-0"
                              >
                                <div className="flex items-center justify-between text-xs">
                                  <span className="font-semibold text-slate-800">
                                    Regla: {rule.ruleType === 'brand' ? 'Marca' : 'Categoría'}{' '}
                                    {rule.matchValue}
                                  </span>
                                  <span
                                    className={`font-mono font-semibold tabular-nums ${
                                      currentSum === requiredTotal
                                        ? 'text-emerald-700'
                                        : 'text-amber-700'
                                    }`}
                                  >
                                    {currentSum} / {requiredTotal} u.
                                  </span>
                                </div>

                                {rule.matchingSkus.map((sku) => {
                                  const key = `${rule.id}:${sku.skuId}`;
                                  const val = slotCounts[key] || 0;
                                  return (
                                    <div
                                      key={sku.skuId}
                                      className="flex items-center justify-between gap-2 text-xs"
                                    >
                                      <div className="min-w-0">
                                        <div className="truncate font-medium text-slate-800">
                                          {sku.name} · {sku.flavor} ·{' '}
                                          <span className="font-mono">{sku.weightGrams}g</span>
                                        </div>
                                        <div className="text-[11px] text-slate-400 tabular-nums">
                                          {sku.stockDisponible} disp. · vence{' '}
                                          {formatShortDate(sku.expiresAt)}
                                        </div>
                                      </div>
                                      <div className="flex items-center gap-1.5 shrink-0">
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setSlotCounts({ ...slotCounts, [key]: Math.max(0, val - 1) })
                                          }
                                          className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-slate-300"
                                        >
                                          <Minus className="h-3.5 w-3.5" />
                                        </button>
                                        <input
                                          type="number"
                                          min={0}
                                          max={sku.stockDisponible}
                                          value={val}
                                          onChange={(e) =>
                                            setSlotCounts({
                                              ...slotCounts,
                                              [key]: Math.min(
                                                sku.stockDisponible,
                                                Math.max(0, parseInt(e.target.value, 10) || 0)
                                              ),
                                            })
                                          }
                                          className="h-10 w-14 rounded-md border border-slate-300 text-center font-mono text-xs"
                                        />
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setSlotCounts({
                                              ...slotCounts,
                                              [key]: Math.min(sku.stockDisponible, val + 1),
                                            })
                                          }
                                          className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-slate-300"
                                        >
                                          <Plus className="h-3.5 w-3.5" />
                                        </button>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            );
                          })}
                      </div>
                    )}
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleAddToCart}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-emerald-600 bg-white px-4 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-50"
                  >
                    <ShoppingCart className="h-3.5 w-3.5" />
                    <span>Agregar ítem al pedido</span>
                  </button>
                </div>
              </div>

              {/* Ítems agregados al carrito */}
              {cartItems.length > 0 && (
                <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-3.5">
                  <div className="text-xs font-semibold text-slate-800">
                    Ítems en este pedido ({cartItems.length})
                  </div>
                  <ul className="divide-y divide-slate-100 text-xs">
                    {cartItems.map((line) => (
                      <li key={line.uid} className="flex items-center justify-between gap-3 py-2">
                        <div className="min-w-0">
                          <div className="font-medium text-slate-900">
                            <span className="font-mono font-semibold text-emerald-700">{line.quantity}×</span>{' '}
                            {line.label}
                          </div>
                          {line.selectionSummary && (
                            <div className="truncate text-[11px] text-slate-500">
                              {line.selectionSummary}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-mono font-semibold text-slate-800 tabular-nums">
                            {formatCLP(line.unitPriceCLP * line.quantity)}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setCartItems((prev) => prev.filter((c) => c.uid !== line.uid))
                            }
                            className="inline-flex h-9 w-9 items-center justify-center rounded-md text-slate-400 hover:text-red-600"
                            aria-label="Quitar del pedido"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Descuento opcional (CLP)</label>
                  <input
                    type="number"
                    min={0}
                    step={100}
                    value={discountCLP}
                    onChange={(e) => setDiscountCLP(Math.max(0, Number(e.target.value) || 0))}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Notas del pedido</label>
                  <input
                    type="text"
                    placeholder="Ej. Entregar sábado AM / promo Live"
                    value={orderNotes}
                    onChange={(e) => setOrderNotes(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 text-sm"
                  />
                </div>
              </div>

              {cartItems.length > 0 && (
                <div className="flex items-center justify-between rounded-lg bg-slate-50 px-4 py-3 text-xs">
                  <span className="text-slate-600">
                    Subtotal {formatCLP(cartSubtotal)} + Envío {formatCLP(shippingCostCLP)}
                    {discountCLP > 0 ? ` - Desc. ${formatCLP(discountCLP)}` : ''}
                  </span>
                  <span className="font-mono text-base font-bold text-slate-900 tabular-nums">
                    Total {formatCLP(cartTotal)}
                  </span>
                </div>
              )}

              {createError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {createError}
                </div>
              )}

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="min-h-[44px] rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="min-h-[44px] rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  {creating ? 'Reservando...' : 'Reservar Stock'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Simulador API Bot WhatsApp */}
      {showBotDrawer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Simulador API para Bot WhatsApp (Lista para conectar luego)
                </h3>
                <p className="mt-1 text-xs text-slate-500">
                  Prueba el catálogo en vivo y la reserva FEFO automática en{' '}
                  <code className="font-mono">POST /api/v1/orders/reserve</code>.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowBotDrawer(false)}
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={botLoading}
                onClick={() => void testBotCatalog()}
                className="min-h-[44px] rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
              >
                1. GET /api/bot/catalog
              </button>
              <button
                type="button"
                disabled={botLoading}
                onClick={() => void testBotReserveFEFO()}
                className="min-h-[44px] rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                2. POST /api/v1/orders/reserve (Pack FEFO)
              </button>
            </div>

            <pre className="mt-4 max-h-80 overflow-auto rounded-lg border border-slate-200 bg-slate-950 p-4 font-mono text-xs text-slate-100">
              {botLog || 'Selecciona una acción arriba para inspeccionar la respuesta JSON en tiempo real.'}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
};
