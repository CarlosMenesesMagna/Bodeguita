import React, { useMemo, useState } from 'react';
import { Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatCLP } from '../lib/format';
import type { Pack, PackRuleType, SKU } from '../types';

interface PacksViewProps {
  packs: Pack[];
  skus: SKU[];
  onRefresh: () => Promise<void>;
}

interface RuleDraft {
  id?: string;
  ruleType: PackRuleType;
  skuId?: string;
  matchValue: string;
  requiredQty: number;
  skuQuery?: string;
}

function estimateRuleUnitCost(
  rule: { ruleType: PackRuleType; skuId?: string; matchValue: string },
  skus: SKU[]
): number {
  if (rule.ruleType === 'sku' && rule.skuId) {
    const exact = skus.find((s) => s.id === rule.skuId);
    return exact ? exact.unitCostCLP : 0;
  }
  const target = rule.matchValue.trim().toLowerCase();
  const matching = skus.filter((s) =>
    rule.ruleType === 'brand'
      ? s.brand.trim().toLowerCase() === target
      : s.category.trim().toLowerCase() === target
  );
  if (matching.length === 0) return 0;
  const total = matching.reduce((acc, s) => acc + s.unitCostCLP, 0);
  return Math.round(total / matching.length);
}

export const PacksView: React.FC<PacksViewProps> = ({ packs, skus, onRefresh }) => {
  const [showModal, setShowModal] = useState(false);
  const [editingPackId, setEditingPackId] = useState<string | null>(null);
  const [packCode, setPackCode] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [salePriceCLP, setSalePriceCLP] = useState(34990);

  const [rules, setRules] = useState<RuleDraft[]>([
    { ruleType: 'brand', matchValue: 'Mizo', requiredQty: 10 },
    { ruleType: 'brand', matchValue: 'Tika', requiredQty: 10 },
  ]);

  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const brands = useMemo(() => Array.from(new Set(skus.map((s) => s.brand))).sort(), [skus]);
  const categories = useMemo(() => Array.from(new Set(skus.map((s) => s.category))).sort(), [skus]);

  const draftFinancials = useMemo(() => {
    const totalUnits = rules.reduce((acc, r) => acc + Math.max(0, r.requiredQty), 0);
    const estCostCLP = rules.reduce(
      (acc, r) => acc + estimateRuleUnitCost(r, skus) * Math.max(0, r.requiredQty),
      0
    );
    const estMarginCLP = salePriceCLP - estCostCLP;
    const estMarginPct = salePriceCLP > 0 ? (estMarginCLP * 100) / salePriceCLP : 0;
    return { totalUnits, estCostCLP, estMarginCLP, estMarginPct };
  }, [rules, skus, salePriceCLP]);

  const openCreateModal = () => {
    setEditingPackId(null);
    setPackCode('');
    setName('');
    setDescription('');
    setSalePriceCLP(19990);
    setRules([
      ...(skus[0]
        ? [
            {
              ruleType: 'sku' as const,
              skuId: skus[0].id,
              matchValue: `${skus[0].brand} ${skus[0].name} · ${skus[0].flavor} ${skus[0].weightGrams}g`,
              requiredQty: 6,
              skuQuery: '',
            },
          ]
        : []),
      { ruleType: 'brand', matchValue: brands[0] || 'Mizo', requiredQty: 4 },
    ]);
    setError(null);
    setShowModal(true);
  };

  const openEditModal = (pack: Pack) => {
    setEditingPackId(pack.id);
    setPackCode(pack.packCode);
    setName(pack.name);
    setDescription(pack.description);
    setSalePriceCLP(pack.salePriceCLP);
    setRules(
      pack.rules.length > 0
        ? pack.rules.map((r) => ({
            id: r.id,
            ruleType: r.ruleType,
            skuId: r.skuId,
            matchValue: r.matchValue,
            requiredQty: r.requiredQty,
            skuQuery: '',
          }))
        : [{ ruleType: 'brand', matchValue: brands[0] || 'Mizo', requiredQty: 10 }]
    );
    setError(null);
    setShowModal(true);
  };

  const handleSavePack = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const payloadRules = rules.map((r) =>
        r.ruleType === 'sku'
          ? { id: r.id, ruleType: 'sku', skuId: r.skuId, requiredQty: r.requiredQty }
          : { id: r.id, ruleType: r.ruleType, matchValue: r.matchValue, requiredQty: r.requiredQty }
      );

      if (editingPackId) {
        await apiRequest(`/api/packs/${editingPackId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name,
            description,
            salePriceCLP,
            rules: payloadRules,
          }),
        });
      } else {
        await apiRequest('/api/packs', {
          method: 'POST',
          body: JSON.stringify({
            packCode,
            name,
            description,
            salePriceCLP,
            rules: payloadRules,
          }),
        });
      }
      setShowModal(false);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error guardando pack');
    } finally {
      setSaving(false);
    }
  };

  const handleDeletePack = async (id: string) => {
    setDeletingId(id);
    try {
      await apiRequest(`/api/packs/${id}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error eliminando pack');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Packs Armables, Mixtos y Fijos
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Combina reglas por SKU/sabor y gramaje exactos con cuotas por marca o categoría a elección (y surtido FEFO).
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateModal}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" />
          <span>Nuevo Pack</span>
        </button>
      </div>

      {packs.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-12 text-center">
          <p className="text-sm font-medium text-slate-700">No hay packs configurados.</p>
          <button
            type="button"
            onClick={openCreateModal}
            className="mt-3 min-h-[44px] rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white"
          >
            Crear primer Pack
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {packs.map((pack) => {
            const lowPack = pack.packsDisponibles <= 5;
            const isConfirmingDelete = confirmDeleteId === pack.id;
            const hasFixed = pack.resolvedRules.some((r) => r.ruleType === 'sku');
            const hasFlex = pack.resolvedRules.some((r) => r.ruleType !== 'sku');
            const modeLabel = hasFixed && hasFlex ? 'Mixto' : hasFlex ? 'Elegible' : 'Fijo';
            const estCostCLP = pack.resolvedRules.reduce(
              (acc, r) => acc + estimateRuleUnitCost(r, skus) * r.requiredQty,
              0
            );
            const estMarginCLP = pack.salePriceCLP - estCostCLP;
            const estMarginPct = pack.salePriceCLP > 0 ? (estMarginCLP * 100) / pack.salePriceCLP : 0;

            return (
              <article
                key={pack.id}
                className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5"
              >
                <div>
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono text-slate-500">
                      {pack.packCode} · {modeLabel}
                    </span>
                    <span
                      className={`font-mono font-semibold tabular-nums ${
                        pack.packsDisponibles === 0
                          ? 'text-red-700'
                          : lowPack
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                      }`}
                    >
                      {pack.packsDisponibles} armables
                    </span>
                  </div>

                  <h3 className="mt-2 text-base font-semibold text-slate-900">{pack.name}</h3>
                  {pack.description && (
                    <p className="mt-1 text-xs text-slate-500">{pack.description}</p>
                  )}

                  <ul className="mt-4 divide-y divide-slate-100 border-t border-slate-100 text-xs">
                    {pack.resolvedRules.map((rule) => {
                      const fixedSku = rule.ruleType === 'sku' ? rule.matchingSkus[0] : null;
                      return (
                        <li key={rule.id} className="flex items-center justify-between gap-2 py-2.5">
                          <div className="min-w-0">
                            {rule.ruleType === 'sku' ? (
                              <>
                                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                                  {rule.requiredQty}×
                                </span>{' '}
                                <span className="text-slate-800">
                                  {fixedSku
                                    ? `${fixedSku.brand} ${fixedSku.name} · ${fixedSku.flavor} ${fixedSku.weightGrams}g`
                                    : rule.matchValue}
                                </span>
                                <div className="text-[11px] text-slate-400">
                                  SKU y sabor específico obligatorio
                                </div>
                              </>
                            ) : (
                              <>
                                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                                  {rule.requiredQty} u.
                                </span>{' '}
                                <span className="text-slate-700">
                                  {rule.ruleType === 'brand' ? 'Marca' : 'Categoría'}{' '}
                                  <strong>{rule.matchValue}</strong>
                                </span>
                                <div className="text-[11px] text-slate-400">
                                  {rule.matchingSkus.length} sabores/gramajes a elección
                                </div>
                              </>
                            )}
                          </div>
                          <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                            {rule.totalAvailablePool} disp.
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>

                <div className="mt-4 space-y-3 border-t border-slate-100 pt-3">
                  <div className="flex items-baseline justify-between">
                    <span className="text-xs text-slate-500">Precio cerrado</span>
                    <span className="font-mono text-lg font-bold text-slate-900 tabular-nums">
                      {formatCLP(pack.salePriceCLP)}
                    </span>
                  </div>

                  {estCostCLP > 0 && (
                    <div className="flex items-center justify-between rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] tabular-nums">
                      <span className="text-slate-500">
                        Costo est. insumos: <strong className="font-mono text-slate-700">{formatCLP(estCostCLP)}</strong>
                      </span>
                      <span
                        className={`font-mono font-semibold ${
                          estMarginPct < 20 ? 'text-amber-700' : 'text-emerald-700'
                        }`}
                      >
                        Margen {estMarginPct.toFixed(1)}% ({formatCLP(estMarginCLP)})
                      </span>
                    </div>
                  )}

                  {isConfirmingDelete ? (
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-red-50 p-2">
                      <span className="text-xs font-medium text-red-800">¿Eliminar pack?</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="min-h-[44px] rounded-md border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700"
                        >
                          No
                        </button>
                        <button
                          type="button"
                          disabled={deletingId === pack.id}
                          onClick={() => void handleDeletePack(pack.id)}
                          className="min-h-[44px] rounded-md bg-red-600 px-3 text-xs font-semibold text-white hover:bg-red-700"
                        >
                          {deletingId === pack.id ? 'Borrando...' : 'Sí, borrar'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => openEditModal(pack)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        <span>Editar</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(pack.id)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Eliminar</span>
                      </button>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Modal Crear / Editar Pack con Reglas Unificadas */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {editingPackId ? 'Editar Pack y Reglas' : 'Crear Nuevo Pack'}
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  En cada línea elige si la cuota es un SKU/sabor específico o una marca/categoría a elección.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
                aria-label="Cerrar modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSavePack} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Código Pack</label>
                  <input
                    type="text"
                    required
                    disabled={Boolean(editingPackId)}
                    placeholder="PK-NARAN-10"
                    value={packCode}
                    onChange={(e) => setPackCode(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 font-mono text-sm disabled:bg-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Precio Cerrado (CLP)</label>
                  <input
                    type="number"
                    min={500}
                    required
                    value={salePriceCLP}
                    onChange={(e) => setSalePriceCLP(Number(e.target.value))}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 font-mono text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">Nombre comercial</label>
                <input
                  type="text"
                  required
                  placeholder="Pack 6 Mizo Choco Naranja 100g + 4 Mizo a elección"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">Descripción</label>
                <input
                  type="text"
                  placeholder="Detalle para operadora y Bot WhatsApp"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>

              {/* Resumen financiero en vivo del pack */}
              <div className="grid grid-cols-3 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs tabular-nums">
                <div>
                  <div className="text-[11px] text-slate-500">Costo insumos est.</div>
                  <div className="font-mono font-semibold text-slate-900">
                    {formatCLP(draftFinancials.estCostCLP)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Utilidad est.</div>
                  <div
                    className={`font-mono font-semibold ${
                      draftFinancials.estMarginCLP < 0 ? 'text-red-700' : 'text-emerald-700'
                    }`}
                  >
                    {formatCLP(draftFinancials.estMarginCLP)}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[11px] text-slate-500">Margen bruto est.</div>
                  <div
                    className={`font-mono font-bold ${
                      draftFinancials.estMarginPct < 20 ? 'text-amber-700' : 'text-emerald-700'
                    }`}
                  >
                    {draftFinancials.estMarginPct.toFixed(1)}%
                  </div>
                </div>
              </div>

              <div className="space-y-3 rounded-lg bg-slate-50 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-800">
                    Reglas del Pack ({draftFinancials.totalUnits} unidades totales)
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setRules([
                        ...rules,
                        { ruleType: 'brand', matchValue: brands[0] || 'Mizo', requiredQty: 4 },
                      ])
                    }
                    className="min-h-[44px] rounded-lg px-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-50"
                  >
                    + Agregar regla
                  </button>
                </div>

                {rules.map((rule, idx) => {
                  const valueOptions = rule.ruleType === 'brand' ? brands : categories;
                  const q = (rule.skuQuery || '').trim().toLowerCase();
                  const filteredSkus = skus.filter((s) => {
                    if (s.id === rule.skuId) return true;
                    if (!q) return true;
                    return `${s.brand} ${s.name} ${s.flavor} ${s.skuCode} ${s.weightGrams}g`
                      .toLowerCase()
                      .includes(q);
                  });

                  return (
                    <div
                      key={idx}
                      className="space-y-2 rounded-lg border border-slate-200 bg-white p-3"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={rule.ruleType}
                          onChange={(e) => {
                            const nextType = e.target.value as PackRuleType;
                            const next = [...rules];
                            if (nextType === 'sku') {
                              const firstSku = skus[0];
                              next[idx] = {
                                ...next[idx],
                                ruleType: 'sku',
                                skuId: firstSku?.id,
                                skuQuery: '',
                                matchValue: firstSku
                                  ? `${firstSku.brand} ${firstSku.name} · ${firstSku.flavor} ${firstSku.weightGrams}g`
                                  : '',
                              };
                            } else {
                              const opts = nextType === 'brand' ? brands : categories;
                              next[idx] = {
                                ...next[idx],
                                ruleType: nextType,
                                skuId: undefined,
                                skuQuery: '',
                                matchValue: opts[0] || '',
                              };
                            }
                            setRules(next);
                          }}
                          className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium"
                        >
                          <option value="sku">SKU / Sabor específico</option>
                          <option value="brand">Marca (a elección)</option>
                          <option value="category">Categoría (a elección)</option>
                        </select>

                        {rule.ruleType !== 'sku' && (
                          <select
                            value={rule.matchValue}
                            onChange={(e) => {
                              const next = [...rules];
                              next[idx] = { ...next[idx], matchValue: e.target.value };
                              setRules(next);
                            }}
                            className="min-h-[44px] min-w-[160px] flex-1 rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                          >
                            {valueOptions.map((val) => (
                              <option key={val} value={val}>
                                {val}
                              </option>
                            ))}
                          </select>
                        )}

                        <div className="flex items-center gap-1.5 ml-auto">
                          <span className="text-[11px] text-slate-500">Cant.</span>
                          <input
                            type="number"
                            min={1}
                            value={rule.requiredQty}
                            onChange={(e) => {
                              const next = [...rules];
                              next[idx] = {
                                ...next[idx],
                                requiredQty: Math.max(1, Number(e.target.value)),
                              };
                              setRules(next);
                            }}
                            className="min-h-[44px] w-20 rounded-lg border border-slate-300 bg-white px-2 text-center font-mono text-sm"
                          />
                        </div>

                        {rules.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setRules(rules.filter((_, i) => i !== idx))}
                            className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-400 hover:text-red-600"
                            aria-label="Quitar regla"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>

                      {rule.ruleType === 'sku' && (
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <div className="relative">
                            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                            <input
                              type="text"
                              placeholder="Buscar sabor o marca..."
                              value={rule.skuQuery || ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                const next = [...rules];
                                next[idx] = { ...next[idx], skuQuery: val };
                                setRules(next);
                              }}
                              className="min-h-[44px] w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-2.5 text-xs focus:border-emerald-600 focus:bg-white focus:outline-none"
                            />
                          </div>
                          <select
                            value={rule.skuId || ''}
                            onChange={(e) => {
                              const sku = skus.find((s) => s.id === e.target.value);
                              const next = [...rules];
                              next[idx] = {
                                ...next[idx],
                                skuId: e.target.value,
                                matchValue: sku
                                  ? `${sku.brand} ${sku.name} · ${sku.flavor} ${sku.weightGrams}g`
                                  : '',
                              };
                              setRules(next);
                            }}
                            className="min-h-[44px] sm:col-span-2 rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                          >
                            {filteredSkus.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.brand} {s.name} · {s.flavor} {s.weightGrams}g ({s.stockDisponible} disp.)
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {error && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {error}
                </div>
              )}

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="min-h-[44px] rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-[44px] rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  {saving ? 'Guardando...' : editingPackId ? 'Actualizar Pack' : 'Guardar Pack'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
