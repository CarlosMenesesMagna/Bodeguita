import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Minus,
  Pencil,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatCLP, formatShortDate } from '../lib/format';
import type { Pack, PackRule, PackRuleType, SKU } from '../types';

interface PacksViewProps {
  packs: Pack[];
  skus: SKU[];
  onRefresh: () => Promise<void>;
}

interface SlotDraft {
  id?: string;
  ruleType: PackRuleType;
  skuId?: string;
  label: string;
  matchValue: string;
  matchValues: string[];
  allowedSkuIds: string[];
  requiredQty: number;
  skuQuery: string;
  restrictSubset: boolean;
}

function getMatchingSkusForSlot(slot: SlotDraft, skus: SKU[]): SKU[] {
  const sortFefo = (list: SKU[]) =>
    [...list].sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));

  if (slot.ruleType === 'sku') {
    const exact = skus.find((s) => s.id === slot.skuId);
    return exact ? [exact] : [];
  }
  if (slot.ruleType === 'custom') {
    const set = new Set(slot.allowedSkuIds);
    return sortFefo(skus.filter((s) => set.has(s.id)));
  }
  const targets = new Set(slot.matchValues.map((v) => v.trim().toLowerCase()).filter(Boolean));
  if (targets.size === 0) return [];
  const base = skus.filter((s) =>
    slot.ruleType === 'brand'
      ? targets.has(s.brand.trim().toLowerCase())
      : targets.has(s.category.trim().toLowerCase())
  );
  if (slot.restrictSubset) {
    const allowed = new Set(slot.allowedSkuIds);
    return sortFefo(base.filter((s) => allowed.has(s.id)));
  }
  return sortFefo(base);
}

function getBaseCandidatesForSlot(slot: SlotDraft, skus: SKU[]): SKU[] {
  if (slot.ruleType === 'sku' || slot.ruleType === 'custom') {
    return skus;
  }
  const targets = new Set(slot.matchValues.map((v) => v.trim().toLowerCase()).filter(Boolean));
  if (targets.size === 0) return [];
  return skus.filter((s) =>
    slot.ruleType === 'brand'
      ? targets.has(s.brand.trim().toLowerCase())
      : targets.has(s.category.trim().toLowerCase())
  );
}

function estimateSlotCost(slot: SlotDraft, skus: SKU[]): number {
  const matching = getMatchingSkusForSlot(slot, skus);
  if (matching.length === 0) return 0;
  const total = matching.reduce((acc, s) => acc + s.unitCostCLP, 0);
  return Math.round(total / matching.length);
}

function estimateResolvedRuleCost(rule: PackRule): number {
  if (rule.matchingSkus.length === 0) return 0;
  const total = rule.matchingSkus.reduce((acc, s) => acc + s.unitCostCLP, 0);
  return Math.round(total / rule.matchingSkus.length);
}

function getSlotTitle(slot: SlotDraft, idx: number): string {
  if (slot.label.trim()) return slot.label.trim();
  if (slot.ruleType === 'sku') return `Slot ${idx + 1} · SKU Fijo`;
  if (slot.ruleType === 'custom') return `Slot ${idx + 1} · Lista Manual`;
  if (slot.matchValues.length > 0) {
    return `Slot ${idx + 1} · ${slot.matchValues.join(' + ')}`;
  }
  return `Slot ${idx + 1}`;
}

export const PacksView: React.FC<PacksViewProps> = ({ packs, skus, onRefresh }) => {
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingPackId, setEditingPackId] = useState<string | null>(null);
  const [packCode, setPackCode] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [salePriceCLP, setSalePriceCLP] = useState(19990);

  const [slots, setSlots] = useState<SlotDraft[]>([]);
  const [previewSlotIndex, setPreviewSlotIndex] = useState<'all' | number>('all');
  const [previewSearch, setPreviewSearch] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const brands = useMemo(() => Array.from(new Set(skus.map((s) => s.brand))).sort(), [skus]);
  const categories = useMemo(() => Array.from(new Set(skus.map((s) => s.category))).sort(), [skus]);

  const brandSkuCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of skus) {
      map.set(s.brand, (map.get(s.brand) || 0) + 1);
    }
    return map;
  }, [skus]);

  const categorySkuCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of skus) {
      map.set(s.category, (map.get(s.category) || 0) + 1);
    }
    return map;
  }, [skus]);

  const slotEvaluations = useMemo(() => {
    return slots.map((slot) => {
      const matched = getMatchingSkusForSlot(slot, skus);
      const baseCandidates = getBaseCandidatesForSlot(slot, skus);
      const totalStock = matched.reduce((acc, s) => acc + Math.max(0, s.stockDisponible), 0);
      const armableCount = slot.requiredQty > 0 ? Math.floor(totalStock / slot.requiredQty) : 0;
      const missingCriteria =
        (slot.ruleType === 'brand' || slot.ruleType === 'category') &&
        slot.matchValues.length === 0;
      const emptyPool = matched.length === 0;
      const lowStock = matched.length > 0 && totalStock < slot.requiredQty;
      return {
        slot,
        matched,
        baseCandidates,
        totalStock,
        armableCount,
        missingCriteria,
        emptyPool,
        lowStock,
      };
    });
  }, [slots, skus]);

  const draftFinancials = useMemo(() => {
    const totalUnits = slots.reduce((acc, s) => acc + Math.max(0, s.requiredQty), 0);
    const estCostCLP = slots.reduce(
      (acc, s) => acc + estimateSlotCost(s, skus) * Math.max(0, s.requiredQty),
      0
    );
    const estMarginCLP = salePriceCLP - estCostCLP;
    const estMarginPct = salePriceCLP > 0 ? (estMarginCLP * 100) / salePriceCLP : 0;
    const packsArmables =
      slotEvaluations.length > 0
        ? Math.min(...slotEvaluations.map((ev) => ev.armableCount))
        : 0;
    const totalUniqueMatchedIds = new Set(
      slotEvaluations.flatMap((ev) => ev.matched.map((m) => m.id))
    ).size;
    return { totalUnits, estCostCLP, estMarginCLP, estMarginPct, packsArmables, totalUniqueMatchedIds };
  }, [slots, skus, salePriceCLP, slotEvaluations]);

  const openCreateEditor = () => {
    setEditingPackId(null);
    setPackCode('');
    setName('');
    setDescription('');
    setSalePriceCLP(19990);
    const defaultBrands = brands.slice(0, Math.min(2, brands.length));
    setSlots([
      {
        ruleType: 'brand',
        label: defaultBrands.length > 0 ? `Entre ${defaultBrands.join(' y ')}` : '',
        matchValue: defaultBrands.join(' + '),
        matchValues: defaultBrands,
        allowedSkuIds: [],
        requiredQty: 20,
        restrictSubset: false,
        skuQuery: '',
      },
    ]);
    setPreviewSlotIndex('all');
    setPreviewSearch('');
    setError(null);
    setEditorOpen(true);
  };

  const openEditEditor = (pack: Pack) => {
    setEditingPackId(pack.id);
    setPackCode(pack.packCode);
    setName(pack.name);
    setDescription(pack.description);
    setSalePriceCLP(pack.salePriceCLP);
    setSlots(
      pack.rules.length > 0
        ? pack.rules.map((r) => {
            const matchValues =
              r.matchValues && r.matchValues.length > 0
                ? r.matchValues
                : (r.ruleType === 'brand' || r.ruleType === 'category') && r.matchValue
                  ? [r.matchValue]
                  : [];
            const allowedSkuIds = r.allowedSkuIds || [];
            return {
              id: r.id,
              ruleType: r.ruleType,
              skuId: r.skuId,
              label: r.label || '',
              matchValue: r.matchValue,
              matchValues,
              allowedSkuIds,
              requiredQty: r.requiredQty,
              restrictSubset: r.ruleType === 'custom' || allowedSkuIds.length > 0,
              skuQuery: '',
            };
          })
        : [
            {
              ruleType: 'brand',
              label: '',
              matchValue: brands[0] || '',
              matchValues: brands[0] ? [brands[0]] : [],
              allowedSkuIds: [],
              requiredQty: 10,
              restrictSubset: false,
              skuQuery: '',
            },
          ]
    );
    setPreviewSlotIndex('all');
    setPreviewSearch('');
    setError(null);
    setEditorOpen(true);
  };

  const updateSlotAt = (idx: number, nextSlot: SlotDraft) => {
    setSlots((prev) => prev.map((item, i) => (i === idx ? nextSlot : item)));
  };

  const addNewSlot = (presetType: PackRuleType = 'brand') => {
    const newIndex = slots.length;
    if (presetType === 'category') {
      const firstCat = categories[0] ? [categories[0]] : [];
      setSlots([
        ...slots,
        {
          ruleType: 'category',
          label: firstCat[0] ? `${firstCat[0]} surtidos` : '',
          matchValue: firstCat.join(' + '),
          matchValues: firstCat,
          allowedSkuIds: [],
          requiredQty: 6,
          restrictSubset: false,
          skuQuery: '',
        },
      ]);
    } else if (presetType === 'sku') {
      const firstSku = skus[0];
      setSlots([
        ...slots,
        {
          ruleType: 'sku',
          skuId: firstSku?.id,
          label: '',
          matchValue: firstSku
            ? `${firstSku.brand} ${firstSku.name} · ${firstSku.flavor} ${firstSku.weightGrams}g`
            : '',
          matchValues: [],
          allowedSkuIds: [],
          requiredQty: 2,
          restrictSubset: false,
          skuQuery: '',
        },
      ]);
    } else {
      const firstBrand = brands[0] ? [brands[0]] : [];
      setSlots([
        ...slots,
        {
          ruleType: 'brand',
          label: '',
          matchValue: firstBrand.join(' + '),
          matchValues: firstBrand,
          allowedSkuIds: [],
          requiredQty: 6,
          restrictSubset: false,
          skuQuery: '',
        },
      ]);
    }
    setPreviewSlotIndex(newIndex);
  };

  const removeSlotAt = (idx: number) => {
    if (slots.length <= 1) return;
    setSlots((prev) => prev.filter((_, i) => i !== idx));
    if (previewSlotIndex === idx || (typeof previewSlotIndex === 'number' && previewSlotIndex >= slots.length - 1)) {
      setPreviewSlotIndex('all');
    }
  };

  const handleSlotTypeChange = (idx: number, nextType: PackRuleType) => {
    const slot = slots[idx];
    if (nextType === 'sku') {
      const firstSku = skus[0];
      updateSlotAt(idx, {
        ...slot,
        ruleType: 'sku',
        skuId: firstSku?.id,
        label: '',
        matchValue: firstSku
          ? `${firstSku.brand} ${firstSku.name} · ${firstSku.flavor} ${firstSku.weightGrams}g`
          : '',
        matchValues: [],
        allowedSkuIds: [],
        restrictSubset: false,
        skuQuery: '',
      });
      return;
    }

    if (nextType === 'custom') {
      updateSlotAt(idx, {
        ...slot,
        ruleType: 'custom',
        skuId: undefined,
        label: slot.label || 'Selección manual',
        matchValue: '',
        matchValues: [],
        allowedSkuIds: slot.allowedSkuIds,
        restrictSubset: true,
        skuQuery: '',
      });
      return;
    }

    const opts = nextType === 'brand' ? brands : categories;
    const initial = opts[0] ? [opts[0]] : [];
    updateSlotAt(idx, {
      ...slot,
      ruleType: nextType,
      skuId: undefined,
      label: '',
      matchValue: initial.join(' + '),
      matchValues: initial,
      allowedSkuIds: [],
      restrictSubset: false,
      skuQuery: '',
    });
  };

  const toggleSlotCriterionValue = (idx: number, val: string) => {
    const slot = slots[idx];
    const exists = slot.matchValues.includes(val);
    const nextValues = exists
      ? slot.matchValues.filter((v) => v !== val)
      : [...slot.matchValues, val];
    const nextTargetSet = new Set(nextValues.map((v) => v.toLowerCase()));
    const validIds = new Set(
      skus
        .filter((s) =>
          slot.ruleType === 'brand'
            ? nextTargetSet.has(s.brand.toLowerCase())
            : nextTargetSet.has(s.category.toLowerCase())
        )
        .map((s) => s.id)
    );
    updateSlotAt(idx, {
      ...slot,
      matchValues: nextValues,
      matchValue: nextValues.join(' + '),
      allowedSkuIds: slot.allowedSkuIds.filter((id) => validIds.has(id)),
    });
  };

  const toggleSlotAllowedSku = (idx: number, skuId: string) => {
    const slot = slots[idx];
    const exists = slot.allowedSkuIds.includes(skuId);
    const nextAllowed = exists
      ? slot.allowedSkuIds.filter((id) => id !== skuId)
      : [...slot.allowedSkuIds, skuId];
    updateSlotAt(idx, {
      ...slot,
      allowedSkuIds: nextAllowed,
    });
  };

  const setSlotQuantity = (idx: number, nextQty: number) => {
    const slot = slots[idx];
    updateSlotAt(idx, {
      ...slot,
      requiredQty: Math.max(1, Math.round(nextQty) || 1),
    });
  };

  const handleSavePack = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (slots.length === 0) {
      setError('El pack debe tener al menos un slot de selección.');
      return;
    }

    for (let i = 0; i < slotEvaluations.length; i++) {
      const ev = slotEvaluations[i];
      const r = ev.slot;
      if ((r.ruleType === 'brand' || r.ruleType === 'category') && r.matchValues.length === 0) {
        setError(
          `El Slot #${i + 1} debe tener al menos una ${r.ruleType === 'brand' ? 'marca' : 'categoría'} seleccionada.`
        );
        return;
      }
      if (r.ruleType !== 'sku' && r.restrictSubset && r.allowedSkuIds.length === 0) {
        setError(
          `En el Slot #${i + 1} activaste subconjunto exacto pero no marcaste ningún producto.`
        );
        return;
      }
      if (r.ruleType === 'sku' && !r.skuId) {
        setError(`El Slot #${i + 1} requiere seleccionar un SKU fijo.`);
        return;
      }
      if (ev.emptyPool) {
        setError(
          `El Slot #${i + 1} no coincide con ningún producto activo en tu inventario.`
        );
        return;
      }
    }

    setSaving(true);
    try {
      const payloadRules = slots.map((r) => {
        if (r.ruleType === 'sku') {
          return {
            id: r.id,
            ruleType: 'sku' as const,
            skuId: r.skuId,
            requiredQty: r.requiredQty,
          };
        }
        if (r.ruleType === 'custom') {
          return {
            id: r.id,
            ruleType: 'custom' as const,
            label: r.label,
            allowedSkuIds: r.allowedSkuIds,
            requiredQty: r.requiredQty,
          };
        }
        return {
          id: r.id,
          ruleType: r.ruleType,
          label: r.label,
          matchValue: r.matchValues.join(' + '),
          matchValues: r.matchValues,
          allowedSkuIds: r.restrictSubset ? r.allowedSkuIds : [],
          requiredQty: r.requiredQty,
        };
      });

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
      setEditorOpen(false);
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

  const previewQueryClean = previewSearch.trim().toLowerCase();
  const visiblePreviewEvaluations = useMemo(() => {
    const entries = slotEvaluations.map((ev, idx) => ({ ...ev, idx }));
    if (previewSlotIndex === 'all') return entries;
    return entries.filter((ev) => ev.idx === previewSlotIndex);
  }, [slotEvaluations, previewSlotIndex]);

  // --- Vista Estudio de Creación / Edición de Slots en tiempo real ---
  if (editorOpen) {
    return (
      <div className="space-y-6">
        <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div className="flex items-start gap-3">
            <button
              type="button"
              onClick={() => setEditorOpen(false)}
              className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 shrink-0"
              aria-label="Volver al catálogo de packs"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {editingPackId
                  ? `Configurar Pack y Slots · ${packCode}`
                  : 'Nuevo Pack y Grupos de Selección'}
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Define criterios por marca, categoría o selección manual, ajusta unidades requeridas y valida en vivo los SKUs incluidos.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setEditorOpen(false)}
            className="min-h-[44px] rounded-lg border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            Volver al listado
          </button>
        </div>

        <form
          onSubmit={handleSavePack}
          className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12"
        >
          {/* Columna Izquierda: Datos del Pack + Editor de Slots */}
          <div className="space-y-6 lg:col-span-7">
            <section className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-slate-900">
                1. Información Comercial del Pack
              </h3>

              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Código Pack</label>
                  <input
                    type="text"
                    required
                    disabled={Boolean(editingPackId)}
                    placeholder="PK-MIZO-TIKA-20"
                    value={packCode}
                    onChange={(e) => setPackCode(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 font-mono text-sm disabled:bg-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Precio Cerrado (CLP)
                  </label>
                  <input
                    type="number"
                    min={500}
                    required
                    value={salePriceCLP}
                    onChange={(e) => setSalePriceCLP(Number(e.target.value) || 0)}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 font-mono text-sm tabular-nums"
                  />
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Nombre comercial
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="Pack 20 unidades entre Mizo y Tika"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Descripción</label>
                  <input
                    type="text"
                    placeholder="Detalle para toma de pedido y WhatsApp"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 text-sm"
                  />
                </div>
              </div>
            </section>

            {/* Sección 2: Grupos de Selección (Slots) */}
            <section className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex flex-col gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    2. Grupos de Selección (Slots)
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                    {slots.length} {slots.length === 1 ? 'grupo configurado' : 'grupos configurados'} ·{' '}
                    <span className="font-mono font-semibold text-slate-700">
                      {draftFinancials.totalUnits} u.
                    </span>{' '}
                    totales por pack
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => addNewSlot('brand')}
                    className="inline-flex min-h-[40px] items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>+ Marca</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => addNewSlot('category')}
                    className="inline-flex min-h-[40px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>+ Categoría</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => addNewSlot('sku')}
                    className="inline-flex min-h-[40px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>+ SKU fijo</span>
                  </button>
                </div>
              </div>

              <div className="divide-y divide-slate-200">
                {slots.map((slot, idx) => {
                  const ev = slotEvaluations[idx];
                  const q = slot.skuQuery.trim().toLowerCase();
                  const filteredCandidates = ev.baseCandidates.filter((s) => {
                    if (slot.ruleType === 'sku' && s.id === slot.skuId) return true;
                    if (!q) return true;
                    return `${s.brand} ${s.name} ${s.flavor} ${s.category} ${s.skuCode} ${s.weightGrams}g`
                      .toLowerCase()
                      .includes(q);
                  });
                  const criteriaOptions = slot.ruleType === 'brand' ? brands : categories;
                  const criteriaCounts =
                    slot.ruleType === 'brand' ? brandSkuCounts : categorySkuCounts;

                  return (
                    <div key={slot.id || `slot-${idx}`} className="space-y-4 py-5 first:pt-4 last:pb-1">
                      {/* Cabecera del Slot */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs">
                          <span className="font-mono font-bold text-slate-900">
                            Slot #{idx + 1}
                          </span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span className="font-mono text-slate-500 tabular-nums">
                            {ev.matched.length} SKUs · {ev.totalStock} u. disp.
                          </span>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setPreviewSlotIndex(idx)}
                            className="min-h-[36px] rounded-md px-2.5 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-50 whitespace-nowrap"
                          >
                            Ver en vista previa
                          </button>
                          {slots.length > 1 && (
                            <button
                              type="button"
                              onClick={() => removeSlotAt(idx)}
                              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 text-slate-400 hover:border-red-200 hover:bg-red-50 hover:text-red-600"
                              aria-label={`Eliminar Slot ${idx + 1}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Criterio de filtrado (Marca / Categoría / Lista Manual / SKU Fijo) + Contador de unidades */}
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-12 sm:items-end">
                        <div className="sm:col-span-7">
                          <label className="mb-1.5 block text-[11px] font-semibold text-slate-600">
                            Criterio de filtrado del grupo
                          </label>
                          <div className="grid grid-cols-4 gap-1 rounded-lg bg-slate-100 p-1">
                            {(
                              [
                                { key: 'brand', label: 'Marca' },
                                { key: 'category', label: 'Categoría' },
                                { key: 'custom', label: 'Manual' },
                                { key: 'sku', label: 'SKU Fijo' },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.key}
                                type="button"
                                onClick={() => handleSlotTypeChange(idx, opt.key)}
                                className={`min-h-[36px] rounded-md px-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                                  slot.ruleType === opt.key
                                    ? 'bg-white text-slate-900 shadow-xs'
                                    : 'text-slate-600 hover:text-slate-900'
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* Contador de unidades requeridas */}
                        <div className="sm:col-span-5">
                          <label className="mb-1.5 block text-[11px] font-semibold text-slate-600">
                            Unidades requeridas
                          </label>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setSlotQuantity(idx, slot.requiredQty - 1)}
                              disabled={slot.requiredQty <= 1}
                              className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                              aria-label={`Restar unidades del Slot ${idx + 1}`}
                            >
                              <Minus className="h-4 w-4" />
                            </button>
                            <input
                              type="number"
                              min={1}
                              value={slot.requiredQty}
                              onChange={(e) =>
                                setSlotQuantity(idx, parseInt(e.target.value, 10) || 1)
                              }
                              aria-label={`Unidades requeridas Slot ${idx + 1}`}
                              className="h-11 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 text-center font-mono text-sm font-bold text-slate-900 tabular-nums"
                            />
                            <button
                              type="button"
                              onClick={() => setSlotQuantity(idx, slot.requiredQty + 1)}
                              className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                              aria-label={`Sumar unidades al Slot ${idx + 1}`}
                            >
                              <Plus className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setSlotQuantity(idx, slot.requiredQty + 5)}
                              className="inline-flex h-11 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 px-2.5 font-mono text-xs font-semibold text-slate-700 hover:bg-slate-100"
                              title="Sumar 5 unidades"
                            >
                              +5
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* Nombre visible del grupo (para grupos flexibles) */}
                      {slot.ruleType !== 'sku' && (
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-slate-600">
                            Etiqueta del grupo al tomar pedido (opcional)
                          </label>
                          <input
                            type="text"
                            value={slot.label}
                            onChange={(e) =>
                              updateSlotAt(idx, { ...slot, label: e.target.value })
                            }
                            placeholder={
                              slot.ruleType === 'brand'
                                ? 'Ej. 20 unidades entre Mizo y Tika'
                                : slot.ruleType === 'category'
                                  ? 'Ej. Alfajores surtidos a elección'
                                  : 'Ej. Selección especial Live'
                            }
                            className="min-h-[40px] w-full rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs focus:border-emerald-600 focus:bg-white focus:outline-none"
                          />
                        </div>
                      )}

                      {/* Controles dinámicos según criterio */}
                      {(slot.ruleType === 'brand' || slot.ruleType === 'category') && (
                        <div className="space-y-3 rounded-lg bg-slate-50 p-3.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-slate-700">
                              {slot.ruleType === 'brand'
                                ? 'Selecciona marcas incluidas:'
                                : 'Selecciona categorías incluidas:'}
                            </span>
                            <div className="flex items-center gap-3 text-[11px]">
                              <button
                                type="button"
                                onClick={() =>
                                  updateSlotAt(idx, {
                                    ...slot,
                                    matchValues: [...criteriaOptions],
                                    matchValue: criteriaOptions.join(' + '),
                                  })
                                }
                                className="font-semibold text-emerald-700 hover:underline"
                              >
                                Marcar todas
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  updateSlotAt(idx, {
                                    ...slot,
                                    matchValues: [],
                                    matchValue: '',
                                    allowedSkuIds: [],
                                  })
                                }
                                className="font-medium text-slate-500 hover:underline"
                              >
                                Limpiar
                              </button>
                            </div>
                          </div>

                          {criteriaOptions.length === 0 ? (
                            <p className="text-xs text-slate-500">
                              No hay productos cargados todavía en Inventario.
                            </p>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {criteriaOptions.map((val) => {
                                const selected = slot.matchValues.includes(val);
                                const count = criteriaCounts.get(val) || 0;
                                return (
                                  <button
                                    key={val}
                                    type="button"
                                    onClick={() => toggleSlotCriterionValue(idx, val)}
                                    className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors whitespace-nowrap ${
                                      selected
                                        ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                                    }`}
                                  >
                                    {selected && <Check className="h-3.5 w-3.5 text-emerald-700" />}
                                    <span>{val}</span>
                                    <span className="font-mono text-[11px] opacity-70 tabular-nums">
                                      ({count})
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          {slot.matchValues.length > 0 && (
                            <div className="space-y-2 border-t border-slate-200 pt-3">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateSlotAt(idx, {
                                        ...slot,
                                        restrictSubset: false,
                                        allowedSkuIds: [],
                                      })
                                    }
                                    className={`min-h-[36px] rounded-md px-2.5 text-[11px] font-semibold ${
                                      !slot.restrictSubset
                                        ? 'bg-slate-900 text-white'
                                        : 'border border-slate-200 bg-white text-slate-600'
                                    }`}
                                  >
                                    Todo el criterio ({ev.baseCandidates.length})
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateSlotAt(idx, {
                                        ...slot,
                                        restrictSubset: true,
                                        allowedSkuIds:
                                          slot.allowedSkuIds.length > 0
                                            ? slot.allowedSkuIds
                                            : ev.baseCandidates.map((s) => s.id),
                                      })
                                    }
                                    className={`min-h-[36px] rounded-md px-2.5 text-[11px] font-semibold ${
                                      slot.restrictSubset
                                        ? 'bg-emerald-700 text-white'
                                        : 'border border-slate-200 bg-white text-slate-600'
                                    }`}
                                  >
                                    Refinar subconjunto
                                    {slot.restrictSubset ? ` (${slot.allowedSkuIds.length})` : ''}
                                  </button>
                                </div>

                                {slot.restrictSubset && (
                                  <div className="flex items-center gap-3 text-[11px]">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateSlotAt(idx, {
                                          ...slot,
                                          allowedSkuIds: filteredCandidates.map((s) => s.id),
                                        })
                                      }
                                      className="font-semibold text-emerald-700 hover:underline"
                                    >
                                      Marcar visibles
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateSlotAt(idx, { ...slot, allowedSkuIds: [] })
                                      }
                                      className="font-medium text-slate-500 hover:underline"
                                    >
                                      Limpiar
                                    </button>
                                  </div>
                                )}
                              </div>

                              {slot.restrictSubset && (
                                <div className="space-y-2">
                                  <div className="relative">
                                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                                    <input
                                      type="text"
                                      placeholder="Filtrar sabores dentro de la selección..."
                                      value={slot.skuQuery}
                                      onChange={(e) =>
                                        updateSlotAt(idx, { ...slot, skuQuery: e.target.value })
                                      }
                                      className="min-h-[38px] w-full rounded-lg border border-slate-200 bg-white pl-8 pr-2.5 text-xs focus:border-emerald-600 focus:outline-none"
                                    />
                                  </div>
                                  <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1.5">
                                    {filteredCandidates.map((sku) => {
                                      const checked = slot.allowedSkuIds.includes(sku.id);
                                      return (
                                        <label
                                          key={sku.id}
                                          className="flex min-h-[36px] cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-xs hover:bg-slate-50"
                                        >
                                          <span className="flex min-w-0 items-center gap-2">
                                            <input
                                              type="checkbox"
                                              checked={checked}
                                              onChange={() => toggleSlotAllowedSku(idx, sku.id)}
                                              className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
                                            />
                                            <span className="truncate text-slate-800">
                                              <strong>{sku.brand}</strong> {sku.name} · {sku.flavor}{' '}
                                              <span className="font-mono text-slate-500">
                                                {sku.weightGrams}g
                                              </span>
                                            </span>
                                          </span>
                                          <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                                            {sku.stockDisponible} disp.
                                          </span>
                                        </label>
                                      );
                                    })}
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {slot.ruleType === 'custom' && (
                        <div className="space-y-2 rounded-lg bg-slate-50 p-3.5">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-semibold text-slate-700">
                              Productos habilitados ({slot.allowedSkuIds.length})
                            </span>
                            <button
                              type="button"
                              onClick={() => updateSlotAt(idx, { ...slot, allowedSkuIds: [] })}
                              className="text-[11px] font-medium text-slate-500 hover:underline"
                            >
                              Limpiar selección
                            </button>
                          </div>
                          <div className="relative">
                            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                            <input
                              type="text"
                              placeholder="Buscar producto, sabor, marca o categoría..."
                              value={slot.skuQuery}
                              onChange={(e) =>
                                updateSlotAt(idx, { ...slot, skuQuery: e.target.value })
                              }
                              className="min-h-[40px] w-full rounded-lg border border-slate-200 bg-white pl-8 pr-2.5 text-xs focus:border-emerald-600 focus:outline-none"
                            />
                          </div>
                          <div className="max-h-52 space-y-1 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1.5">
                            {filteredCandidates.map((sku) => {
                              const checked = slot.allowedSkuIds.includes(sku.id);
                              return (
                                <label
                                  key={sku.id}
                                  className="flex min-h-[36px] cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-xs hover:bg-slate-50"
                                >
                                  <span className="flex min-w-0 items-center gap-2">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() => toggleSlotAllowedSku(idx, sku.id)}
                                      className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
                                    />
                                    <span className="truncate text-slate-800">
                                      <strong>{sku.brand}</strong> {sku.name} · {sku.flavor}{' '}
                                      <span className="font-mono text-slate-500">
                                        {sku.weightGrams}g
                                      </span>
                                    </span>
                                  </span>
                                  <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                                    {sku.stockDisponible} disp.
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {slot.ruleType === 'sku' && (
                        <div className="grid grid-cols-1 gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-3">
                          <div className="relative">
                            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                            <input
                              type="text"
                              placeholder="Buscar sabor o marca..."
                              value={slot.skuQuery}
                              onChange={(e) =>
                                updateSlotAt(idx, { ...slot, skuQuery: e.target.value })
                              }
                              className="min-h-[44px] w-full rounded-lg border border-slate-200 bg-white pl-8 pr-2.5 text-xs focus:border-emerald-600 focus:outline-none"
                            />
                          </div>
                          <select
                            value={slot.skuId || ''}
                            onChange={(e) => {
                              const sku = skus.find((s) => s.id === e.target.value);
                              updateSlotAt(idx, {
                                ...slot,
                                skuId: e.target.value,
                                matchValue: sku
                                  ? `${sku.brand} ${sku.name} · ${sku.flavor} ${sku.weightGrams}g`
                                  : '',
                              });
                            }}
                            className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs sm:col-span-2"
                          >
                            {filteredCandidates.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.brand} {s.name} · {s.flavor} {s.weightGrams}g ({s.stockDisponible}{' '}
                                disp.)
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          </div>

          {/* Columna Derecha: Vista Previa en Tiempo Real de Productos Filtrados */}
          <aside className="space-y-4 lg:sticky lg:top-20 lg:col-span-5">
            <section className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Vista Previa del Conjunto
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Validación en tiempo real de los productos que entran en cada slot.
                  </p>
                </div>
                <span
                  className={`inline-flex items-center gap-1 font-mono text-xs font-bold tabular-nums shrink-0 ${
                    draftFinancials.packsArmables === 0
                      ? 'text-red-700'
                      : draftFinancials.packsArmables <= 5
                        ? 'text-amber-700'
                        : 'text-emerald-700'
                  }`}
                >
                  {draftFinancials.packsArmables > 0 && (
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                  )}
                  <span>{draftFinancials.packsArmables} armables</span>
                </span>
              </div>

              {/* Métricas en vivo del pack */}
              <div className="mt-4 grid grid-cols-2 gap-3 border-y border-slate-100 py-3 text-xs tabular-nums sm:grid-cols-4">
                <div>
                  <div className="text-[11px] text-slate-500">SKUs válidos</div>
                  <div className="font-mono text-sm font-bold text-slate-900">
                    {draftFinancials.totalUniqueMatchedIds}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Unid. / pack</div>
                  <div className="font-mono text-sm font-bold text-slate-900">
                    {draftFinancials.totalUnits} u.
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Costo est.</div>
                  <div className="font-mono text-sm font-bold text-slate-900">
                    {formatCLP(draftFinancials.estCostCLP)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Margen est.</div>
                  <div
                    className={`font-mono text-sm font-bold ${
                      draftFinancials.estMarginPct < 20 ? 'text-amber-700' : 'text-emerald-700'
                    }`}
                  >
                    {draftFinancials.estMarginPct.toFixed(1)}%
                  </div>
                </div>
              </div>

              {/* Pestañas por slot y buscador de vista previa */}
              <div className="mt-4 space-y-2.5">
                <div className="flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() => setPreviewSlotIndex('all')}
                    className={`min-h-[34px] rounded-md px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                      previewSlotIndex === 'all'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Todos ({slots.length})
                  </button>
                  {slots.map((s, i) => (
                    <button
                      key={s.id || `pv-${i}`}
                      type="button"
                      onClick={() => setPreviewSlotIndex(i)}
                      className={`min-h-[34px] rounded-md px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                        previewSlotIndex === i
                          ? 'bg-white text-emerald-800 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Slot #{i + 1} ({slotEvaluations[i]?.matched.length ?? 0})
                    </button>
                  ))}
                </div>

                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    placeholder="Buscar producto o sabor en vista previa..."
                    value={previewSearch}
                    onChange={(e) => setPreviewSearch(e.target.value)}
                    className="min-h-[38px] w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-2.5 text-xs focus:border-emerald-600 focus:bg-white focus:outline-none"
                  />
                </div>
              </div>

              {/* Listado en vivo de SKUs filtrados por slot */}
              <div className="mt-4 max-h-[420px] space-y-4 overflow-y-auto pr-1">
                {visiblePreviewEvaluations.map((ev) => {
                  const shownSkus = ev.matched.filter((sku) => {
                    if (!previewQueryClean) return true;
                    return `${sku.brand} ${sku.name} ${sku.flavor} ${sku.category} ${sku.skuCode}`
                      .toLowerCase()
                      .includes(previewQueryClean);
                  });

                  return (
                    <div key={ev.slot.id || `preview-${ev.idx}`} className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-1.5 text-xs">
                        <span className="truncate font-semibold text-slate-900">
                          {getSlotTitle(ev.slot, ev.idx)}
                        </span>
                        <span
                          className={`font-mono text-[11px] font-semibold tabular-nums shrink-0 ${
                            ev.emptyPool
                              ? 'text-red-700'
                              : ev.lowStock
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                          }`}
                        >
                          Req. {ev.slot.requiredQty} u. · {ev.totalStock} disp.
                        </span>
                      </div>

                      {ev.emptyPool ? (
                        <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-700">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>
                            {ev.missingCriteria
                              ? 'Selecciona al menos una marca o categoría para ver los productos.'
                              : 'Ningún SKU activo coincide con el filtro actual.'}
                          </span>
                        </div>
                      ) : shownSkus.length === 0 ? (
                        <p className="py-2 text-center text-[11px] text-slate-400">
                          Sin coincidencias para «{previewSearch}».
                        </p>
                      ) : (
                        <div className="divide-y divide-slate-100">
                          {shownSkus.map((sku) => (
                            <div
                              key={sku.id}
                              className="flex items-center justify-between gap-2 py-2 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="truncate font-medium text-slate-900">
                                  {sku.brand} {sku.name} · {sku.flavor}
                                </div>
                                <div className="truncate text-[11px] text-slate-500">
                                  {sku.category} ·{' '}
                                  <span className="font-mono">{sku.weightGrams}g</span> · vto{' '}
                                  <span className="font-mono tabular-nums">
                                    {formatShortDate(sku.expiresAt)}
                                  </span>
                                </div>
                              </div>
                              <div className="text-right font-mono text-[11px] tabular-nums shrink-0">
                                <div
                                  className={`font-semibold ${
                                    sku.stockDisponible <= 0 ? 'text-red-600' : 'text-slate-800'
                                  }`}
                                >
                                  {sku.stockDisponible} disp.
                                </div>
                                <div className="text-slate-500">{formatCLP(sku.unitCostCLP)}</div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {error && (
                <div
                  role="alert"
                  className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                >
                  {error}
                </div>
              )}

              <div className="mt-5 flex items-center justify-end gap-3 border-t border-slate-100 pt-4">
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  className="min-h-[44px] rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-[44px] rounded-lg bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  {saving
                    ? 'Guardando...'
                    : editingPackId
                      ? 'Guardar cambios del Pack'
                      : 'Crear Pack'}
                </button>
              </div>
            </section>
          </aside>
        </form>
      </div>
    );
  }

  // --- Vista Catálogo de Packs ---
  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Packs Armables, Mixtos y Fijos
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Crea y administra grupos de selección (slots) por marca, categoría o SKU exacto con vista previa en vivo.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateEditor}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" />
          <span>Nuevo Pack y Slots</span>
        </button>
      </div>

      {packs.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-12 text-center">
          <p className="text-sm font-medium text-slate-700">No hay packs configurados.</p>
          <button
            type="button"
            onClick={openCreateEditor}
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
              (acc, r) => acc + estimateResolvedRuleCost(r) * r.requiredQty,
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
                      const groupTitle =
                        rule.label ||
                        (rule.matchValues && rule.matchValues.length > 0
                          ? rule.matchValues.join(' + ')
                          : rule.matchValue);
                      const hasSubsetRestriction =
                        rule.ruleType === 'custom' || (rule.allowedSkuIds?.length ?? 0) > 0;
                      const kindTag =
                        rule.ruleType === 'brand'
                          ? 'Marca'
                          : rule.ruleType === 'category'
                            ? 'Categoría'
                            : 'Selección';
                      return (
                        <li key={rule.id} className="flex items-start justify-between gap-2 py-2.5">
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
                                <span className="text-slate-800">
                                  {kindTag}: <strong>{groupTitle}</strong>
                                </span>
                                <div className="mt-0.5 text-[11px] text-slate-400">
                                  {rule.matchingSkus.length} SKUs elegibles{' '}
                                  {hasSubsetRestriction ? '(subconjunto)' : '(dinámico)'}
                                </div>
                                {rule.matchingSkus.length > 0 && (
                                  <div className="mt-1 truncate text-[11px] text-slate-500">
                                    {rule.matchingSkus
                                      .slice(0, 3)
                                      .map((m) => `${m.brand} ${m.flavor}`)
                                      .join(' · ')}
                                    {rule.matchingSkus.length > 3
                                      ? ` (+${rule.matchingSkus.length - 3} más)`
                                      : ''}
                                  </div>
                                )}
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
                        Costo est.:{' '}
                        <strong className="font-mono text-slate-700">
                          {formatCLP(estCostCLP)}
                        </strong>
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
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => openEditEditor(pack)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
                      >
                        <SlidersHorizontal className="h-3.5 w-3.5" />
                        <span>Editar y Slots</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditEditor(pack)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                        aria-label={`Editar ${pack.name}`}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(pack.id)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 whitespace-nowrap"
                        aria-label={`Eliminar ${pack.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
