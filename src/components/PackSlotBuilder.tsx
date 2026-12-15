import React, { useMemo, useState } from 'react';
import { CheckCircle2, Minus, Plus, RotateCcw, Search, Sparkles, X } from 'lucide-react';
import { formatShortDate } from '../lib/format';
import type { Pack, PackRule } from '../types';

interface PackSlotBuilderProps {
  pack: Pack;
  quantity: number;
  autoFill: boolean;
  onChangeAutoFill: (autoFill: boolean) => void;
  slotCounts: Record<string, number>;
  onChangeSlotCounts: (next: Record<string, number>) => void;
  /** Units already reserved by other items in the same draft cart */
  cartUsedBySku?: Map<string, number>;
}

function getRuleLabel(rule: PackRule): string {
  if (rule.label && rule.label.trim()) return rule.label.trim();
  if (rule.ruleType === 'custom') return `Selección personalizada`;
  if (rule.matchValues && rule.matchValues.length > 0) {
    return rule.matchValues.join(' + ');
  }
  return rule.matchValue;
}

export const PackSlotBuilder: React.FC<PackSlotBuilderProps> = ({
  pack,
  quantity,
  autoFill,
  onChangeAutoFill,
  slotCounts,
  onChangeSlotCounts,
  cartUsedBySku,
}) => {
  const [groupSearch, setGroupSearch] = useState<Record<string, string>>({});
  const [groupBrandFilter, setGroupBrandFilter] = useState<Record<string, string>>({});

  const fixedRules = useMemo(
    () => pack.resolvedRules.filter((r) => r.ruleType === 'sku'),
    [pack.resolvedRules]
  );
  const flexRules = useMemo(
    () => pack.resolvedRules.filter((r) => r.ruleType !== 'sku'),
    [pack.resolvedRules]
  );
  const hasFlexRules = flexRules.length > 0;

  const getSkuMaxForRule = (ruleId: string, skuId: string, stockDisponible: number): number => {
    const usedInOtherCartItems = cartUsedBySku?.get(skuId) ?? 0;
    const usedInOtherRules = flexRules.reduce((acc, r) => {
      if (r.id === ruleId) return acc;
      return acc + (slotCounts[`${r.id}:${skuId}`] || 0);
    }, 0);
    const usedInFixed = fixedRules.reduce((acc, r) => {
      if (r.skuId !== skuId) return acc;
      return acc + r.requiredQty * quantity;
    }, 0);
    return Math.max(0, stockDisponible - usedInOtherCartItems - usedInOtherRules - usedInFixed);
  };

  const handleAutoFillRuleFEFO = (rule: PackRule) => {
    const requiredTotal = rule.requiredQty * quantity;
    const currentSum = rule.matchingSkus.reduce(
      (acc, s) => acc + (slotCounts[`${rule.id}:${s.skuId}`] || 0),
      0
    );
    let remaining = requiredTotal - currentSum;
    if (remaining <= 0) return;

    const next = { ...slotCounts };
    // matchingSkus comes sorted FEFO (expiresAt ASC) from backend
    for (const sku of rule.matchingSkus) {
      if (remaining <= 0) break;
      const key = `${rule.id}:${sku.skuId}`;
      const currentVal = next[key] || 0;
      const maxAllowed = getSkuMaxForRule(rule.id, sku.skuId, sku.stockDisponible);
      const room = Math.max(0, maxAllowed - currentVal);
      if (room <= 0) continue;
      const add = Math.min(room, remaining);
      next[key] = currentVal + add;
      remaining -= add;
    }
    onChangeSlotCounts(next);
  };

  const handleClearRule = (rule: PackRule) => {
    const next = { ...slotCounts };
    for (const sku of rule.matchingSkus) {
      delete next[`${rule.id}:${sku.skuId}`];
    }
    onChangeSlotCounts(next);
  };

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3.5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <span className="text-xs font-semibold text-slate-900">
            Armado del Pack ({pack.name})
          </span>
          <p className="text-[11px] text-slate-500">
            Reparte las cantidades entre los productos habilitados de cada grupo.
          </p>
        </div>

        {hasFlexRules && (
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 shrink-0">
            <button
              type="button"
              onClick={() => onChangeAutoFill(false)}
              className={`min-h-[36px] rounded-md px-3 text-xs font-medium ${
                !autoFill ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Elegir Sabores
            </button>
            <button
              type="button"
              onClick={() => onChangeAutoFill(true)}
              className={`min-h-[36px] rounded-md px-3 text-xs font-medium ${
                autoFill ? 'bg-white text-emerald-700 shadow-xs' : 'text-slate-600'
              }`}
            >
              Automático FEFO
            </button>
          </div>
        )}
      </div>

      {/* Ítems fijos */}
      {fixedRules.length > 0 && (
        <div className="space-y-1.5 rounded-lg bg-slate-50 p-3 text-xs">
          <div className="font-semibold text-slate-700">Componentes fijos incluidos:</div>
          {fixedRules.map((rule) => {
            const s = rule.matchingSkus[0];
            const needed = rule.requiredQty * quantity;
            const insufficient = rule.totalAvailablePool < needed;
            return (
              <div key={rule.id} className="flex items-center justify-between gap-2">
                <span className="text-slate-800">
                  <strong className="font-mono text-slate-900">{needed}×</strong>{' '}
                  {s ? `${s.brand} ${s.name} · ${s.flavor} ${s.weightGrams}g` : rule.matchValue}
                </span>
                <span
                  className={`font-mono text-[11px] tabular-nums shrink-0 ${
                    insufficient ? 'font-semibold text-red-700' : 'text-slate-500'
                  }`}
                >
                  {rule.totalAvailablePool} disp.
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Aviso modo FEFO automático */}
      {hasFlexRules && autoFill && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2.5 text-xs text-emerald-900">
          Los grupos elegibles ({flexRules.map((r) => `${r.requiredQty * quantity} u. ${getRuleLabel(r)}`).join(' · ')})
          se asignarán automáticamente priorizando los productos con fecha de vencimiento más próxima (FEFO).
        </div>
      )}

      {/* Grupos de elección / Slots */}
      {hasFlexRules && !autoFill && (
        <div className="space-y-4">
          {flexRules.map((rule) => {
            const requiredTotal = rule.requiredQty * quantity;
            const currentSum = rule.matchingSkus.reduce(
              (acc, s) => acc + (slotCounts[`${rule.id}:${s.skuId}`] || 0),
              0
            );
            const remaining = requiredTotal - currentSum;
            const isExact = currentSum === requiredTotal;
            const isOver = currentSum > requiredTotal;
            const pct = requiredTotal > 0 ? Math.min(100, Math.round((currentSum * 100) / requiredTotal)) : 0;

            const brandsInGroup = Array.from(new Set(rule.matchingSkus.map((m) => m.brand))).sort();
            const activeBrand = groupBrandFilter[rule.id] || 'all';
            const query = (groupSearch[rule.id] || '').trim().toLowerCase();

            const visibleSkus = rule.matchingSkus.filter((m) => {
              if (activeBrand !== 'all' && m.brand !== activeBrand) return false;
              if (!query) return true;
              return `${m.brand} ${m.name} ${m.flavor} ${m.skuCode} ${m.weightGrams}g`
                .toLowerCase()
                .includes(query);
            });

            const brandCounts = new Map<string, number>();
            for (const m of rule.matchingSkus) {
              const q = slotCounts[`${rule.id}:${m.skuId}`] || 0;
              if (q > 0) brandCounts.set(m.brand, (brandCounts.get(m.brand) || 0) + q);
            }

            return (
              <div
                key={rule.id}
                className={`space-y-2.5 rounded-xl border p-3 ${
                  isExact
                    ? 'border-emerald-300 bg-emerald-50/30'
                    : isOver
                      ? 'border-red-300 bg-red-50/30'
                      : 'border-slate-200 bg-slate-50/50'
                }`}
              >
                {/* Cabecera del grupo + Meta visual */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-bold text-slate-900">
                        {getRuleLabel(rule)}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        ({rule.matchingSkus.length} opciones · {rule.totalAvailablePool} u. disp.)
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`inline-flex items-center gap-1 font-mono text-xs font-bold tabular-nums ${
                        isExact
                          ? 'text-emerald-700'
                          : isOver
                            ? 'text-red-700'
                            : 'text-amber-700'
                      }`}
                    >
                      {isExact && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />}
                      <span>
                        {currentSum} / {requiredTotal} seleccionados
                      </span>
                    </span>
                  </div>
                </div>

                {/* Barra de progreso del grupo */}
                <div className="space-y-1">
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                    <div
                      className={`h-full rounded-full transition-all duration-200 ${
                        isExact ? 'bg-emerald-600' : isOver ? 'bg-red-600' : 'bg-amber-500'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span
                      className={
                        isExact
                          ? 'font-semibold text-emerald-700'
                          : isOver
                            ? 'font-semibold text-red-700'
                            : 'text-slate-600'
                      }
                    >
                      {isExact
                        ? 'Grupo completo y listo'
                        : isOver
                          ? `Te pasaste por ${Math.abs(remaining)} u. — reduce alguna cantidad`
                          : `Faltan ${remaining} u. por repartir`}
                    </span>

                    <div className="flex items-center gap-2">
                      {remaining > 0 && (
                        <button
                          type="button"
                          onClick={() => handleAutoFillRuleFEFO(rule)}
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-md border border-emerald-300 bg-white px-2.5 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-50"
                        >
                          <Sparkles className="h-3 w-3" />
                          <span>Completar FEFO ({remaining})</span>
                        </button>
                      )}
                      {currentSum > 0 && (
                        <button
                          type="button"
                          onClick={() => handleClearRule(rule)}
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 hover:bg-slate-100"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>Limpiar</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Buscador y filtro por marca dentro del grupo */}
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      placeholder="Buscar sabor, producto o código..."
                      value={groupSearch[rule.id] || ''}
                      onChange={(e) =>
                        setGroupSearch({ ...groupSearch, [rule.id]: e.target.value })
                      }
                      className="min-h-[38px] w-full rounded-lg border border-slate-200 bg-white pl-8 pr-8 text-xs focus:border-emerald-600 focus:outline-none"
                    />
                    {groupSearch[rule.id] && (
                      <button
                        type="button"
                        onClick={() => setGroupSearch({ ...groupSearch, [rule.id]: '' })}
                        className="absolute right-2 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                        aria-label="Limpiar búsqueda de sabores"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  {brandsInGroup.length > 1 && (
                    <div className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
                      <button
                        type="button"
                        onClick={() =>
                          setGroupBrandFilter({ ...groupBrandFilter, [rule.id]: 'all' })
                        }
                        className={`h-8 rounded-md px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                          activeBrand === 'all'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Todas
                      </button>
                      {brandsInGroup.map((b) => {
                        const bCount = brandCounts.get(b) || 0;
                        return (
                          <button
                            key={b}
                            type="button"
                            onClick={() =>
                              setGroupBrandFilter({ ...groupBrandFilter, [rule.id]: b })
                            }
                            className={`h-8 rounded-md px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap tabular-nums ${
                              activeBrand === b
                                ? 'bg-white text-emerald-700 shadow-xs'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            {b}
                            {bCount > 0 ? ` (${bCount})` : ''}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Lista directa de SKUs elegibles */}
                {visibleSkus.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-200 bg-white p-4 text-center text-xs text-slate-500">
                    No hay sabores disponibles que coincidan con tu filtro.
                  </div>
                ) : (
                  <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
                    {visibleSkus.map((sku) => {
                      const key = `${rule.id}:${sku.skuId}`;
                      const val = slotCounts[key] || 0;
                      const maxForSku = getSkuMaxForRule(rule.id, sku.skuId, sku.stockDisponible);

                      const setQty = (nextQty: number) => {
                        const clamped = Math.min(maxForSku, Math.max(0, nextQty));
                        const next = { ...slotCounts };
                        if (clamped === 0) {
                          delete next[key];
                        } else {
                          next[key] = clamped;
                        }
                        onChangeSlotCounts(next);
                      };

                      return (
                        <div
                          key={sku.skuId}
                          className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs ${
                            val > 0
                              ? 'border-emerald-300 bg-white'
                              : 'border-slate-200 bg-white'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium text-slate-900">
                              <strong>{sku.brand}</strong> {sku.name} · {sku.flavor}{' '}
                              <span className="font-mono text-slate-500">{sku.weightGrams}g</span>
                            </div>
                            <div className="text-[11px] text-slate-400 tabular-nums">
                              {maxForSku} disp. · vence {formatShortDate(sku.expiresAt)}
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            {requiredTotal >= 10 && remaining >= 5 && val + 5 <= maxForSku && (
                              <button
                                type="button"
                                onClick={() => setQty(val + 5)}
                                className="hidden sm:inline-flex h-10 items-center justify-center rounded-md border border-slate-200 bg-slate-50 px-2 font-mono text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                                title="Sumar 5 unidades"
                              >
                                +5
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setQty(val - 1)}
                              disabled={val <= 0}
                              className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40"
                              aria-label={`Restar ${sku.flavor}`}
                            >
                              <Minus className="h-3.5 w-3.5" />
                            </button>
                            <input
                              type="number"
                              min={0}
                              max={maxForSku}
                              value={val}
                              onChange={(e) => setQty(parseInt(e.target.value, 10) || 0)}
                              className="h-10 w-14 rounded-md border border-slate-300 text-center font-mono text-xs font-semibold tabular-nums"
                              aria-label={`Cantidad ${sku.brand} ${sku.flavor}`}
                            />
                            <button
                              type="button"
                              onClick={() => setQty(val + 1)}
                              disabled={val >= maxForSku}
                              className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40"
                              aria-label={`Sumar ${sku.flavor}`}
                            >
                              <Plus className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
