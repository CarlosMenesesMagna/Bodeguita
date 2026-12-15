import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, Minus, Plus, Search, Store, Truck, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatCLP, formatDateTime, formatShortDate } from '../lib/format';
import type { FeriaSession, SKU } from '../types';

interface FeriaViewProps {
  skus: SKU[];
  sessions: FeriaSession[];
  onRefresh: () => Promise<void>;
}

export const FeriaView: React.FC<FeriaViewProps> = ({ skus, sessions, onRefresh }) => {
  const activeSession = useMemo(
    () => sessions.find((s) => s.status === 'abierta') || null,
    [sessions]
  );

  const skuCostMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of skus) {
      map.set(s.id, s.unitCostCLP);
    }
    return map;
  }, [skus]);

  // Filtros rápidos en tablet para Carga y Cierre
  const [searchQuery, setSearchQuery] = useState('');
  const [brandFilter, setBrandFilter] = useState('all');

  // Estado para Apertura / Carga a Feria
  const [location, setLocation] = useState('Feria Libre Colina (Domingo)');
  const [openNotes, setOpenNotes] = useState('');
  const [loadQuantities, setLoadQuantities] = useState<Record<string, number>>({});
  const [openError, setOpenError] = useState<string | null>(null);
  const [submittingOpen, setSubmittingOpen] = useState(false);

  // Estado para Cierre por Conteo Inverso
  const [leftoverQuantities, setLeftoverQuantities] = useState<Record<string, number>>({});
  const [closeNotes, setCloseNotes] = useState('');
  const [closeError, setCloseError] = useState<string | null>(null);
  const [submittingClose, setSubmittingClose] = useState(false);

  // Detalle expandido en historial
  const [expandedSessionId, setExpandedSessionId] = useState<string | null>(null);

  useEffect(() => {
    if (activeSession) {
      const initLeftovers: Record<string, number> = {};
      for (const item of activeSession.items) {
        initLeftovers[item.skuId] = 0;
      }
      setLeftoverQuantities(initLeftovers);
      setCloseNotes('');
      setCloseError(null);
    }
    setSearchQuery('');
    setBrandFilter('all');
  }, [activeSession?.id]);

  const brands = useMemo(() => {
    if (activeSession) {
      return Array.from(new Set(activeSession.items.map((it) => it.brand))).sort();
    }
    return Array.from(new Set(skus.map((s) => s.brand))).sort();
  }, [activeSession, skus]);

  const filteredOpenSkus = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return skus.filter((s) => {
      if (brandFilter !== 'all' && s.brand !== brandFilter) return false;
      if (!q) return true;
      return `${s.brand} ${s.name} ${s.flavor} ${s.skuCode}`.toLowerCase().includes(q);
    });
  }, [skus, searchQuery, brandFilter]);

  const filteredCloseItems = useMemo(() => {
    if (!activeSession) return [];
    const q = searchQuery.trim().toLowerCase();
    return activeSession.items.filter((it) => {
      if (brandFilter !== 'all' && it.brand !== brandFilter) return false;
      if (!q) return true;
      return `${it.brand} ${it.name} ${it.flavor} ${it.skuCode}`.toLowerCase().includes(q);
    });
  }, [activeSession, searchQuery, brandFilter]);

  const loadSummary = useMemo(() => {
    let totalUnits = 0;
    let potentialRevenue = 0;
    const selectedItems: Array<{ skuId: string; loadedQty: number }> = [];
    for (const s of skus) {
      const qty = loadQuantities[s.id] || 0;
      if (qty > 0) {
        totalUnits += qty;
        potentialRevenue += qty * s.salePriceCLP;
        selectedItems.push({ skuId: s.id, loadedQty: qty });
      }
    }
    return { totalUnits, potentialRevenue, selectedItems };
  }, [skus, loadQuantities]);

  const closeSummary = useMemo(() => {
    if (!activeSession) return { loaded: 0, leftover: 0, sold: 0, revenue: 0, cogs: 0, grossProfit: 0 };
    let loaded = 0;
    let leftover = 0;
    let sold = 0;
    let revenue = 0;
    let cogs = 0;
    for (const item of activeSession.items) {
      const rem = Math.min(item.loadedQty, Math.max(0, leftoverQuantities[item.skuId] ?? 0));
      const itemSold = item.loadedQty - rem;
      const unitCost = item.unitCostCLP ?? skuCostMap.get(item.skuId) ?? 0;
      loaded += item.loadedQty;
      leftover += rem;
      sold += itemSold;
      revenue += itemSold * item.unitPriceCLP;
      cogs += itemSold * unitCost;
    }
    return { loaded, leftover, sold, revenue, cogs, grossProfit: revenue - cogs };
  }, [activeSession, leftoverQuantities, skuCostMap]);

  const applyRecommendedLoad = () => {
    const next: Record<string, number> = {};
    for (const s of skus) {
      if (s.stockDisponible >= 30) {
        next[s.id] = Math.min(40, Math.floor(s.stockDisponible * 0.35));
      }
    }
    setLoadQuantities(next);
  };

  const handleOpenFeria = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loadSummary.selectedItems.length === 0) {
      setOpenError('Selecciona al menos un producto para cargar a la feria.');
      return;
    }
    setOpenError(null);
    setSubmittingOpen(true);
    try {
      await apiRequest('/api/feria/open', {
        method: 'POST',
        body: JSON.stringify({
          location,
          notes: openNotes,
          items: loadSummary.selectedItems,
        }),
      });
      setLoadQuantities({});
      setOpenNotes('');
      await onRefresh();
    } catch (err) {
      setOpenError(err instanceof Error ? err.message : 'Error abriendo feria');
    } finally {
      setSubmittingOpen(false);
    }
  };

  const handleCloseFeria = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession) return;
    setCloseError(null);
    setSubmittingClose(true);
    try {
      const items = activeSession.items.map((item) => ({
        skuId: item.skuId,
        leftoverQty: leftoverQuantities[item.skuId] ?? 0,
      }));
      await apiRequest(`/api/feria/${activeSession.id}/close`, {
        method: 'POST',
        body: JSON.stringify({ notes: closeNotes, items }),
      });
      await onRefresh();
    } catch (err) {
      setCloseError(err instanceof Error ? err.message : 'Error cerrando feria');
    } finally {
      setSubmittingClose(false);
    }
  };

  const pastSessions = useMemo(
    () => sessions.filter((s) => s.status === 'cerrada'),
    [sessions]
  );

  return (
    <div className="space-y-6">
      {activeSession ? (
        /* MODO CIERRE DE FERIA: CONTEO INVERSO (TABLET OPTIMIZED) */
        <form onSubmit={handleCloseFeria} className="space-y-5">
          <div className="rounded-xl border border-emerald-200 bg-white p-5">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700">
                  <Store className="h-4 w-4" />
                  <span>Jornada en curso · Stock bloqueado para Bot WhatsApp</span>
                </div>
                <h2 className="mt-1 text-xl font-bold text-slate-900">
                  {activeSession.location}
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Abierta el {formatDateTime(activeSession.openedAt)} por {activeSession.openedBy}. Ingresa únicamente lo que <strong>sobró</strong> al volver.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-left sm:grid-cols-4 sm:text-right">
                <div>
                  <div className="text-[11px] text-slate-500">Cargado / Vend.</div>
                  <div className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                    {closeSummary.loaded} / <span className="text-emerald-700">{closeSummary.sold} u.</span>
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Ingreso est.</div>
                  <div className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                    {formatCLP(closeSummary.revenue)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Costo (COGS)</div>
                  <div className="font-mono text-sm font-semibold text-slate-700 tabular-nums">
                    {formatCLP(closeSummary.cogs)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Utilidad bruta</div>
                  <div className="font-mono text-sm font-bold text-emerald-700 tabular-nums">
                    {formatCLP(closeSummary.grossProfit)}
                  </div>
                </div>
              </div>
            </div>

            {/* Filtro rápido en terreno */}
            <div className="mt-4 flex flex-col gap-2.5 border-t border-slate-100 pt-4 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  inputMode="search"
                  placeholder="Filtrar producto o sabor..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="h-11 w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-9 text-sm focus:border-emerald-600 focus:bg-white focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Limpiar búsqueda"
                    className="absolute right-2 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1 overflow-x-auto rounded-lg bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setBrandFilter('all')}
                  className={`h-9 rounded-md px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    brandFilter === 'all'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Todas
                </button>
                {brands.map((b) => (
                  <button
                    key={b}
                    type="button"
                    onClick={() => setBrandFilter(b)}
                    className={`h-9 rounded-md px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      brandFilter === b
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {b}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Lista táctil de Conteo Inverso */}
          <div className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">
            {filteredCloseItems.map((item) => {
              const leftover = leftoverQuantities[item.skuId] ?? 0;
              const sold = item.loadedQty - leftover;

              return (
                <div
                  key={item.skuId}
                  className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900">
                      {item.brand} · {item.name}
                    </div>
                    <div className="mt-0.5 text-xs text-slate-500">
                      <span>{item.flavor}{item.weightGrams ? ` · ${item.weightGrams}g` : ''}</span>
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        Cargado: <strong className="text-slate-800">{item.loadedQty}</strong> u.
                      </span>
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{formatCLP(item.unitPriceCLP)} c/u</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-4 sm:justify-end">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium text-slate-600">Sobró:</span>
                      <button
                        type="button"
                        onClick={() =>
                          setLeftoverQuantities({
                            ...leftoverQuantities,
                            [item.skuId]: Math.max(0, leftover - 1),
                          })
                        }
                        className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 active:bg-slate-100"
                        aria-label="Restar 1 sobrante"
                      >
                        <Minus className="h-4 w-4" />
                      </button>

                      <input
                        type="number"
                        min={0}
                        max={item.loadedQty}
                        value={leftover}
                        onChange={(e) => {
                          const val = Math.min(item.loadedQty, Math.max(0, parseInt(e.target.value, 10) || 0));
                          setLeftoverQuantities({ ...leftoverQuantities, [item.skuId]: val });
                        }}
                        className="h-11 w-20 rounded-lg border border-slate-300 text-center font-mono text-base font-semibold text-slate-900 tabular-nums focus:border-emerald-600 focus:outline-none"
                      />

                      <button
                        type="button"
                        onClick={() =>
                          setLeftoverQuantities({
                            ...leftoverQuantities,
                            [item.skuId]: Math.min(item.loadedQty, leftover + 1),
                          })
                        }
                        className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 active:bg-slate-100"
                        aria-label="Sumar 1 sobrante"
                      >
                        <Plus className="h-4 w-4" />
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          setLeftoverQuantities({ ...leftoverQuantities, [item.skuId]: 0 })
                        }
                        className="min-h-[44px] rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-600 hover:bg-slate-50"
                      >
                        Agotado (0)
                      </button>
                    </div>

                    <div className="min-w-[110px] text-right">
                      <div className="font-mono text-sm font-bold text-emerald-700 tabular-nums">
                        {sold} vend.
                      </div>
                      <div className="font-mono text-xs text-slate-500 tabular-nums">
                        {formatCLP(sold * item.unitPriceCLP)}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <label className="block text-xs font-medium text-slate-700">
              Observaciones de cierre (efectivo, transferencias POS, mermas)
            </label>
            <input
              type="text"
              placeholder="Ej. Pagos 65% débito SumUp, 35% efectivo. Sin mermas."
              value={closeNotes}
              onChange={(e) => setCloseNotes(e.target.value)}
              className="mt-1.5 min-h-[44px] w-full rounded-lg border border-slate-300 px-3.5 text-sm"
            />

            {closeError && (
              <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {closeError}
              </div>
            )}

            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-slate-500">
                Al cerrar, {closeSummary.leftover} u. sobrantes volverán automáticamente al stock disponible online.
              </p>
              <button
                type="submit"
                disabled={submittingClose}
                className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg bg-emerald-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
              >
                <CheckCircle2 className="h-4 w-4" />
                <span>
                  {submittingClose ? 'Procesando cierre...' : 'Cerrar Feria y Reintegrar Saldo'}
                </span>
              </button>
            </div>
          </div>
        </form>
      ) : (
        /* MODO APERTURA / CARGA DE CAMIÓN A FERIA */
        <form onSubmit={handleOpenFeria} className="space-y-5">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <h2 className="text-lg font-bold text-slate-900">
                  Carga a Feria Libre (Bloqueo Online)
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  Mueve mercadería desde Bodega Disponible hacia Feria antes de salir. El Bot de WhatsApp dejará de ofrecer esas unidades.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={applyRecommendedLoad}
                  className="min-h-[44px] rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                >
                  Sugerir carga rápida (35%)
                </button>
                <button
                  type="submit"
                  disabled={submittingOpen || loadSummary.totalUnits === 0}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap"
                >
                  <Truck className="h-4 w-4" />
                  <span>
                    {submittingOpen
                      ? 'Abriendo...'
                      : `Abrir Feria (${loadSummary.totalUnits} u. · ${formatCLP(loadSummary.potentialRevenue)})`}
                  </span>
                </button>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700">Ubicación / Feria</label>
                <input
                  type="text"
                  required
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3.5 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Notas de salida</label>
                <input
                  type="text"
                  placeholder="Ej. Puesto #42, llevar toldo y SumUp"
                  value={openNotes}
                  onChange={(e) => setOpenNotes(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3.5 text-sm"
                />
              </div>
            </div>

            {/* Buscador + filtros por marca para tablet */}
            <div className="mt-4 flex flex-col gap-2.5 border-t border-slate-100 pt-4 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  inputMode="search"
                  placeholder="Buscar producto, sabor o código..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="h-11 w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-9 text-sm focus:border-emerald-600 focus:bg-white focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Limpiar búsqueda"
                    className="absolute right-2 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1 overflow-x-auto rounded-lg bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setBrandFilter('all')}
                  className={`h-9 rounded-md px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    brandFilter === 'all'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Todas
                </button>
                {brands.map((b) => (
                  <button
                    key={b}
                    type="button"
                    onClick={() => setBrandFilter(b)}
                    className={`h-9 rounded-md px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      brandFilter === b
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {b}
                  </button>
                ))}
              </div>
            </div>

            {openError && (
              <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {openError}
              </div>
            )}
          </div>

          <div className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">
            {filteredOpenSkus.map((sku) => {
              const qty = loadQuantities[sku.id] || 0;
              return (
                <div
                  key={sku.id}
                  className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900">
                      {sku.brand} · {sku.name} ({sku.flavor} · {sku.weightGrams}g)
                    </div>
                    <div className="mt-0.5 text-xs text-slate-500 tabular-nums">
                      Disponible bodega: <strong className="font-mono text-emerald-700">{sku.stockDisponible}</strong> u.
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      <span className="font-mono">{formatCLP(sku.salePriceCLP)}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 self-end sm:self-center">
                    <button
                      type="button"
                      onClick={() =>
                        setLoadQuantities({
                          ...loadQuantities,
                          [sku.id]: Math.max(0, qty - 5),
                        })
                      }
                      className="inline-flex h-11 min-w-[44px] items-center justify-center rounded-lg border border-slate-300 bg-white px-2 text-xs font-mono font-semibold text-slate-700 active:bg-slate-100"
                    >
                      -5
                    </button>

                    <input
                      type="number"
                      min={0}
                      max={sku.stockDisponible}
                      value={qty}
                      onChange={(e) => {
                        const val = Math.min(sku.stockDisponible, Math.max(0, parseInt(e.target.value, 10) || 0));
                        setLoadQuantities({ ...loadQuantities, [sku.id]: val });
                      }}
                      className="h-11 w-20 rounded-lg border border-slate-300 text-center font-mono text-sm font-semibold text-slate-900 tabular-nums"
                    />

                    <button
                      type="button"
                      onClick={() =>
                        setLoadQuantities({
                          ...loadQuantities,
                          [sku.id]: Math.min(sku.stockDisponible, qty + 10),
                        })
                      }
                      className="inline-flex h-11 min-w-[44px] items-center justify-center rounded-lg border border-slate-300 bg-white px-2 text-xs font-mono font-semibold text-slate-700 active:bg-slate-100"
                    >
                      +10
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </form>
      )}

      {/* Historial de Jornadas Cerradas */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <h3 className="text-sm font-semibold text-slate-900">Historial de Jornadas de Feria</h3>
        {pastSessions.length === 0 ? (
          <p className="mt-2 text-xs text-slate-500">Aún no hay jornadas cerradas registradas.</p>
        ) : (
          <div className="mt-4 space-y-4">
            {pastSessions.map((sess) => {
              const totalSold = sess.items.reduce((acc, it) => acc + (it.soldQty ?? 0), 0);
              const totalLoaded = sess.items.reduce((acc, it) => acc + it.loadedQty, 0);
              const totalCogs = sess.items.reduce((acc, it) => {
                const cost = it.unitCostCLP ?? skuCostMap.get(it.skuId) ?? 0;
                return acc + (it.soldQty ?? 0) * cost;
              }, 0);
              const grossProfit = sess.estimatedRevenueCLP - totalCogs;
              const isExpanded = expandedSessionId === sess.id;

              return (
                <div key={sess.id} className="border-t border-slate-100 pt-4 first:border-t-0 first:pt-0">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <div className="font-medium text-slate-900">{sess.location}</div>
                      <div className="text-xs text-slate-500 tabular-nums">
                        {formatShortDate(sess.sessionDate)} · Cargó {totalLoaded} u. · Vendió {totalSold} u.
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        Costo {formatCLP(totalCogs)} · Utilidad{' '}
                        <strong className="text-emerald-700">{formatCLP(grossProfit)}</strong>
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="font-mono text-base font-bold text-emerald-700 tabular-nums">
                        {formatCLP(sess.estimatedRevenueCLP)}
                      </div>
                      <button
                        type="button"
                        onClick={() => setExpandedSessionId(isExpanded ? null : sess.id)}
                        className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-600 hover:bg-slate-50"
                      >
                        <span>{isExpanded ? 'Ocultar' : 'Detalle'}</span>
                        {isExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>
                  {sess.notes && <p className="mt-1 text-xs text-slate-600">{sess.notes}</p>}

                  {isExpanded && (
                    <div className="mt-3 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <table className="w-full min-w-[520px] text-left text-xs tabular-nums">
                        <thead>
                          <tr className="border-b border-slate-200 text-slate-500">
                            <th className="py-1.5 pr-3">Producto</th>
                            <th className="px-2 py-1.5 text-right">Cargó</th>
                            <th className="px-2 py-1.5 text-right">Sobró</th>
                            <th className="px-2 py-1.5 text-right">Vendió</th>
                            <th className="pl-2 py-1.5 text-right">Venta est.</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/60">
                          {sess.items.map((it) => (
                            <tr key={it.skuId}>
                              <td className="py-1.5 pr-3 font-medium text-slate-800">
                                {it.brand} {it.name} · {it.flavor}
                              </td>
                              <td className="px-2 py-1.5 text-right font-mono">{it.loadedQty}</td>
                              <td className="px-2 py-1.5 text-right font-mono">{it.leftoverQty ?? 0}</td>
                              <td className="px-2 py-1.5 text-right font-mono font-semibold text-emerald-700">
                                {it.soldQty ?? 0}
                              </td>
                              <td className="pl-2 py-1.5 text-right font-mono">
                                {formatCLP((it.soldQty ?? 0) * it.unitPriceCLP)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
