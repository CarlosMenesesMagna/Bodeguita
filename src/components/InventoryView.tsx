import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Download,
  FileSpreadsheet,
  History,
  Package,
  Pencil,
  Plus,
  Search,
  ShoppingCart,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { exportInventoryToExcel } from '../lib/excelInventory';
import { daysUntil, formatCLP, formatDateTime, formatShortDate } from '../lib/format';
import type { SKU, StockMovement, SystemSettings } from '../types';
import { ExcelImportModal } from './ExcelImportModal';

interface InventoryViewProps {
  skus: SKU[];
  movements: StockMovement[];
  settings: SystemSettings;
  userRole?: 'admin' | 'operador';
  onOpenPos?: () => void;
  onRefresh: () => Promise<void>;
}

const MOVEMENT_LABELS: Record<StockMovement['movementType'], string> = {
  restock: 'Ingreso / Reposición',
  merma: 'Merma / Ajuste (-)',
  online_reserve: 'Reserva Online (+)',
  online_confirm: 'Pago Confirmado (-)',
  online_release: 'Liberación Reserva',
  feria_load: 'Carga a Feria',
  feria_sale: 'Venta Feria (-)',
  feria_return: 'Retorno Feria',
  pos_sale: 'Venta POS (-)',
  pos_void: 'Anulación POS (+)',
};

export const InventoryView: React.FC<InventoryViewProps> = ({
  skus,
  movements,
  settings,
  userRole = 'operador',
  onOpenPos,
  onRefresh,
}) => {
  const [subTab, setSubTab] = useState<'catalog' | 'kardex'>('catalog');
  const [search, setSearch] = useState('');
  const [brandFilter, setBrandFilter] = useState<string>('Todas');
  const [alertFilter, setAlertFilter] = useState<'all' | 'low' | 'expiring'>('all');
  const [sortBy, setSortBy] = useState<'brand' | 'fefo' | 'low_stock'>('brand');

  const [kardexSearch, setKardexSearch] = useState('');
  const [kardexType, setKardexType] = useState<string>('all');

  const [adjustTarget, setAdjustTarget] = useState<SKU | null>(null);
  const [adjustDelta, setAdjustDelta] = useState<number>(24);
  const [adjustReason, setAdjustReason] = useState('Reposición proveedor');
  const [adjustError, setAdjustError] = useState<string | null>(null);
  const [savingAdjust, setSavingAdjust] = useState(false);

  const [showSKUModal, setShowSKUModal] = useState(false);
  const [editingSKUId, setEditingSKUId] = useState<string | null>(null);
  const [editingLockedQty, setEditingLockedQty] = useState(0);
  const [confirmArchiveId, setConfirmArchiveId] = useState<string | null>(null);
  const [rowDeleteConfirmId, setRowDeleteConfirmId] = useState<string | null>(null);
  const [rowDeleteForceId, setRowDeleteForceId] = useState<string | null>(null);
  const [rowDeleteError, setRowDeleteError] = useState<string | null>(null);
  const [deletingSkuId, setDeletingSkuId] = useState<string | null>(null);
  const [confirmWipeCatalog, setConfirmWipeCatalog] = useState(false);
  const [wipingCatalog, setWipingCatalog] = useState(false);
  const [showExcelImport, setShowExcelImport] = useState(false);
  const [modalForceDelete, setModalForceDelete] = useState(false);
  const [skuForm, setSkuForm] = useState({
    skuCode: '',
    brand: 'Mizo',
    name: '',
    flavor: '',
    weightGrams: 35,
    category: 'Colación dulce',
    stockFisico: 60,
    minStock: 25,
    unitCostCLP: 750,
    salePriceCLP: 1490,
    expiresAt: new Date(Date.now() + 150 * 86400000).toISOString().slice(0, 10),
  });
  const [skuError, setSkuError] = useState<string | null>(null);
  const [savingSKU, setSavingSKU] = useState(false);

  useEffect(() => {
    if (!adjustTarget && !showSKUModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (adjustTarget && !savingAdjust) setAdjustTarget(null);
        else if (showSKUModal && !savingSKU) setShowSKUModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [adjustTarget, showSKUModal, savingAdjust, savingSKU]);

  const effectiveMin = (s: SKU) => (s.minStock > 0 ? s.minStock : settings.globalMinStockThreshold);

  const brands = useMemo(() => {
    const set = new Set(skus.map((s) => s.brand));
    return ['Todas', ...Array.from(set).sort()];
  }, [skus]);

  const metrics = useMemo(() => {
    let totalCostCLP = 0;
    let totalRetailCLP = 0;
    let totalAvailableUnits = 0;
    let totalFeriaUnits = 0;
    let totalOnlineReserved = 0;
    let lowStockCount = 0;

    for (const s of skus) {
      totalCostCLP += s.stockFisico * s.unitCostCLP;
      totalRetailCLP += s.stockFisico * s.salePriceCLP;
      totalAvailableUnits += s.stockDisponible;
      totalFeriaUnits += s.stockEnFeria;
      totalOnlineReserved += s.stockReservadoOnline;
      if (s.stockDisponible <= effectiveMin(s)) lowStockCount += 1;
    }

    return {
      totalCostCLP,
      totalRetailCLP,
      totalAvailableUnits,
      totalFeriaUnits,
      totalOnlineReserved,
      lowStockCount,
    };
  }, [skus, settings.globalMinStockThreshold]);

  const filteredSKUs = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = skus.filter((s) => {
      if (brandFilter !== 'Todas' && s.brand !== brandFilter) return false;
      if (alertFilter === 'low' && s.stockDisponible > effectiveMin(s)) return false;
      if (alertFilter === 'expiring') {
        const d = daysUntil(s.expiresAt);
        if (d === null || d > settings.expirationAlertDays) return false;
      }
      if (!q) return true;
      return (
        s.skuCode.toLowerCase().includes(q) ||
        s.brand.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.flavor.toLowerCase().includes(q)
      );
    });

    if (sortBy === 'fefo') {
      return [...list].sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
    }
    if (sortBy === 'low_stock') {
      return [...list].sort((a, b) => a.stockDisponible - b.stockDisponible);
    }
    return [...list].sort((a, b) =>
      `${a.brand} ${a.name} ${a.flavor}`.localeCompare(`${b.brand} ${b.name} ${b.flavor}`)
    );
  }, [skus, search, brandFilter, alertFilter, sortBy, settings.globalMinStockThreshold, settings.expirationAlertDays]);

  const filteredMovements = useMemo(() => {
    const q = kardexSearch.trim().toLowerCase();
    return movements.filter((m) => {
      if (kardexType !== 'all' && m.movementType !== kardexType) return false;
      if (!q) return true;
      return (
        m.skuName.toLowerCase().includes(q) ||
        m.note.toLowerCase().includes(q) ||
        m.actorEmail.toLowerCase().includes(q)
      );
    });
  }, [movements, kardexSearch, kardexType]);

  const handleExportCSV = () => {
    const headers = [
      'Codigo SKU',
      'Marca',
      'Producto',
      'Sabor',
      'Gramaje (g)',
      'Categoria',
      'Stock Fisico',
      'Reservado Online',
      'En Feria',
      'Disponible',
      'Stock Minimo',
      'Costo Unitario CLP',
      'Precio Venta CLP',
      'Capital Costo CLP',
      'Vencimiento',
    ];
    const escapeCell = (val: string | number) => `"${String(val).replace(/"/g, '""')}"`;
    const rows = filteredSKUs.map((s) => [
      s.skuCode,
      s.brand,
      s.name,
      s.flavor,
      s.weightGrams,
      s.category,
      s.stockFisico,
      s.stockReservadoOnline,
      s.stockEnFeria,
      s.stockDisponible,
      effectiveMin(s),
      s.unitCostCLP,
      s.salePriceCLP,
      s.stockFisico * s.unitCostCLP,
      s.expiresAt,
    ]);
    const csv = '\uFEFF' + [headers, ...rows].map((r) => r.map(escapeCell).join(';')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `inventario-melivilu-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const openCreateModal = () => {
    setEditingSKUId(null);
    setEditingLockedQty(0);
    setConfirmArchiveId(null);
    setModalForceDelete(false);
    setSkuError(null);
    setSkuForm({
      skuCode: '',
      brand: 'Mizo',
      name: '',
      flavor: '',
      weightGrams: 35,
      category: 'Colación dulce',
      stockFisico: 60,
      minStock: 25,
      unitCostCLP: 750,
      salePriceCLP: 1490,
      expiresAt: new Date(Date.now() + 150 * 86400000).toISOString().slice(0, 10),
    });
    setShowSKUModal(true);
  };

  const openEditModal = (sku: SKU) => {
    setEditingSKUId(sku.id);
    setEditingLockedQty(sku.stockReservadoOnline + sku.stockEnFeria);
    setConfirmArchiveId(null);
    setModalForceDelete(false);
    setSkuError(null);
    setSkuForm({
      skuCode: sku.skuCode,
      brand: sku.brand,
      name: sku.name,
      flavor: sku.flavor,
      weightGrams: sku.weightGrams,
      category: sku.category,
      stockFisico: sku.stockFisico,
      minStock: sku.minStock,
      unitCostCLP: sku.unitCostCLP,
      salePriceCLP: sku.salePriceCLP,
      expiresAt: sku.expiresAt,
    });
    setShowSKUModal(true);
  };

  const handleAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustTarget) return;
    setAdjustError(null);
    setSavingAdjust(true);
    try {
      await apiRequest(`/api/skus/${adjustTarget.id}/adjust`, {
        method: 'POST',
        body: JSON.stringify({ delta: adjustDelta, reason: adjustReason }),
      });
      setAdjustTarget(null);
      await onRefresh();
    } catch (err) {
      setAdjustError(err instanceof Error ? err.message : 'Error ajustando stock');
    } finally {
      setSavingAdjust(false);
    }
  };

  const handleSaveSKU = async (e: React.FormEvent) => {
    e.preventDefault();
    setSkuError(null);
    setSavingSKU(true);
    try {
      if (editingSKUId) {
        await apiRequest(`/api/skus/${editingSKUId}`, {
          method: 'PATCH',
          body: JSON.stringify(skuForm),
        });
      } else {
        await apiRequest('/api/skus', {
          method: 'POST',
          body: JSON.stringify(skuForm),
        });
      }
      setShowSKUModal(false);
      await onRefresh();
    } catch (err) {
      setSkuError(err instanceof Error ? err.message : 'Error guardando SKU');
    } finally {
      setSavingSKU(false);
    }
  };

  const handleArchiveSKU = async (id: string, force = false) => {
    setSkuError(null);
    setRowDeleteError(null);
    setSavingSKU(true);
    setDeletingSkuId(id);
    try {
      await apiRequest(`/api/skus/${id}${force ? '?force=true' : ''}`, { method: 'DELETE' });
      setShowSKUModal(false);
      setRowDeleteConfirmId(null);
      setRowDeleteForceId(null);
      setModalForceDelete(false);
      await onRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error eliminando SKU';
      if (showSKUModal) {
        setSkuError(msg);
        if (msg.includes('forzada') || msg.includes('pendientes') || msg.includes('feria')) {
          setModalForceDelete(true);
        }
      } else {
        setRowDeleteError(msg);
        setRowDeleteForceId(id);
      }
    } finally {
      setSavingSKU(false);
      setDeletingSkuId(null);
    }
  };

  const handleWipeCatalog = async () => {
    setWipingCatalog(true);
    setRowDeleteError(null);
    try {
      await apiRequest('/api/v1/admin/reset-production', {
        method: 'POST',
        body: JSON.stringify({ mode: 'wipe_all', zeroStock: false }),
      });
      setConfirmWipeCatalog(false);
      await onRefresh();
    } catch (err) {
      setRowDeleteError(err instanceof Error ? err.message : 'No se pudo vaciar el catálogo');
    } finally {
      setWipingCatalog(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <div className="flex h-full flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <div>
            <p className="text-xs font-medium text-slate-500">Valorización Costo Bodega</p>
            <p className="mt-2 font-mono text-lg sm:text-2xl font-semibold text-slate-900 tabular-nums">
              {formatCLP(metrics.totalCostCLP)}
            </p>
          </div>
          <p className="mt-2 text-xs text-slate-500 tabular-nums">
            Venta potencial: {formatCLP(metrics.totalRetailCLP)}
          </p>
        </div>

        <div className="flex h-full flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <div>
            <p className="text-xs font-medium text-slate-500">Disponible Online / Bot</p>
            <p className="mt-2 font-mono text-lg sm:text-2xl font-semibold text-emerald-700 tabular-nums">
              {metrics.totalAvailableUnits} u.
            </p>
          </div>
          <p className="mt-2 text-xs text-slate-500 tabular-nums">
            {skus.length} SKUs activos en catálogo
          </p>
        </div>

        <div className="flex h-full flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <div>
            <p className="text-xs font-medium text-slate-500">Reservado Online</p>
            <p className="mt-2 font-mono text-lg sm:text-2xl font-semibold text-amber-700 tabular-nums">
              {metrics.totalOnlineReserved} u.
            </p>
          </div>
          <p className="mt-2 text-xs text-slate-500">Pendiente de validación de pago</p>
        </div>

        <div className="flex h-full flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <div>
            <p className="text-xs font-medium text-slate-500">Asignado a Feria Colina</p>
            <p className="mt-2 font-mono text-lg sm:text-2xl font-semibold text-slate-900 tabular-nums">
              {metrics.totalFeriaUnits} u.
            </p>
          </div>
          <p className="mt-2 text-xs text-slate-500 tabular-nums">
            {metrics.lowStockCount > 0
              ? `${metrics.lowStockCount} SKU(s) bajo stock mínimo`
              : 'Todos los SKUs sobre mínimo'}
          </p>
        </div>
      </section>

      {/* Selector Catálogo vs Kardex + Barra de acciones */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3.5 sm:p-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="inline-flex w-fit rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setSubTab('catalog')}
            className={`inline-flex h-9 items-center gap-2 rounded-md px-3.5 text-xs font-semibold transition-colors whitespace-nowrap ${
              subTab === 'catalog' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Package className="h-3.5 w-3.5 shrink-0" />
            <span>Catálogo ({skus.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('kardex')}
            className={`inline-flex h-9 items-center gap-2 rounded-md px-3.5 text-xs font-semibold transition-colors whitespace-nowrap ${
              subTab === 'kardex' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <History className="h-3.5 w-3.5 shrink-0" />
            <span>Kardex ({movements.length})</span>
          </button>
        </div>

        {subTab === 'catalog' && (
          <div className="flex flex-wrap items-center gap-2">
            {onOpenPos && (
              <button
                type="button"
                onClick={onOpenPos}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-emerald-600 bg-white px-3 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 whitespace-nowrap shrink-0"
              >
                <ShoppingCart className="h-3.5 w-3.5 shrink-0" />
                <span>Venta</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void exportInventoryToExcel(filteredSKUs, effectiveMin)}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              title="Descargar libro Excel (.xlsx) con el catálogo filtrado"
            >
              <Download className="h-3.5 w-3.5 text-slate-500 shrink-0" />
              <span>Excel</span>
            </button>
            <button
              type="button"
              onClick={handleExportCSV}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5 text-slate-400 shrink-0" />
              <span>CSV</span>
            </button>
            <button
              type="button"
              onClick={() => setShowExcelImport(true)}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
              <span>Importar Excel</span>
            </button>
            {userRole === 'admin' && skus.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setRowDeleteError(null);
                  setConfirmWipeCatalog((v) => !v);
                }}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 text-xs font-semibold text-red-700 hover:bg-red-50 whitespace-nowrap shrink-0"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                <span>Vaciar</span>
              </button>
            )}
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4 shrink-0" />
              <span>Nuevo SKU</span>
            </button>
          </div>
        )}
      </div>

      {subTab === 'catalog' && confirmWipeCatalog && (
        <div className="flex flex-col gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-xs sm:flex-row sm:items-center sm:justify-between">
          <div className="text-red-900">
            <strong>¿Vaciar todo el catálogo actual?</strong> Se borrarán los productos, packs, pedidos y ferias de prueba para que cargues los tuyos desde cero.
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setConfirmWipeCatalog(false)}
              className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-3.5 font-semibold text-slate-700"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={wipingCatalog}
              onClick={() => void handleWipeCatalog()}
              className="min-h-[44px] rounded-lg bg-red-600 px-4 font-semibold text-white hover:bg-red-700 disabled:opacity-60"
            >
              {wipingCatalog ? 'Vaciando...' : 'Sí, vaciar todo'}
            </button>
          </div>
        </div>
      )}

      {subTab === 'catalog' && rowDeleteError && (
        <div className="flex flex-col gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-xs sm:flex-row sm:items-center sm:justify-between">
          <span className="text-red-800">{rowDeleteError}</span>
          <div className="flex items-center gap-2 shrink-0">
            {rowDeleteForceId && (
              <button
                type="button"
                disabled={deletingSkuId === rowDeleteForceId}
                onClick={() => void handleArchiveSKU(rowDeleteForceId, true)}
                className="min-h-[44px] rounded-lg bg-red-600 px-3.5 font-semibold text-white hover:bg-red-700"
              >
                Forzar eliminación
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setRowDeleteError(null);
                setRowDeleteForceId(null);
              }}
              className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 font-semibold text-slate-700"
            >
              Cerrar
            </button>
          </div>
        </div>
      )}

      {subTab === 'catalog' ? (
        <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <div className="space-y-3">
            <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  inputMode="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Buscar por marca, sabor o código SKU..."
                  className="h-11 w-full rounded-lg border border-slate-300 bg-white pl-10 pr-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    aria-label="Limpiar búsqueda"
                    className="absolute right-2 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() => setAlertFilter('all')}
                    className={`h-9 rounded-md px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      alertFilter === 'all' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Todos
                  </button>
                  <button
                    type="button"
                    onClick={() => setAlertFilter('low')}
                    className={`h-9 rounded-md px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      alertFilter === 'low' ? 'bg-white text-amber-800 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Bajo mínimo
                  </button>
                  <button
                    type="button"
                    onClick={() => setAlertFilter('expiring')}
                    className={`h-9 rounded-md px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      alertFilter === 'expiring' ? 'bg-white text-red-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Vence ≤ {settings.expirationAlertDays}d
                  </button>
                </div>

                <div className="inline-flex h-11 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5">
                  <ArrowUpDown className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                  <select
                    aria-label="Ordenar inventario"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as 'brand' | 'fefo' | 'low_stock')}
                    className="h-full bg-transparent text-xs font-medium text-slate-700 focus:outline-none"
                  >
                    <option value="brand">Orden: Marca A-Z</option>
                    <option value="fefo">Orden: Vencimiento FEFO</option>
                    <option value="low_stock">Orden: Menor disponible</option>
                  </select>
                </div>
              </div>
            </div>

            {brands.length > 1 && (
              <div className="flex items-center gap-1 overflow-x-auto rounded-lg bg-slate-100 p-1">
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
            )}
          </div>

          {filteredSKUs.length === 0 ? (
            <div className="py-12 text-center">
              {skus.length === 0 ? (
                <>
                  <p className="text-sm font-medium text-slate-700">
                    Tu bodega está vacía y lista para tus propios productos.
                  </p>
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => setShowExcelImport(true)}
                      className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                    >
                      <Upload className="h-4 w-4" />
                      <span>Cargar desde Excel</span>
                    </button>
                    <button
                      type="button"
                      onClick={openCreateModal}
                      className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                    >
                      <Plus className="h-4 w-4" />
                      <span>Agregar primer SKU</span>
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-sm font-medium text-slate-700">No hay productos que coincidan con el filtro.</p>
                  <button
                    type="button"
                    onClick={() => {
                      setSearch('');
                      setBrandFilter('Todas');
                      setAlertFilter('all');
                    }}
                    className="mt-3 min-h-[44px] rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Limpiar filtros
                  </button>
                </>
              )}
            </div>
          ) : (
            <div className="mt-5 overflow-x-auto">
              <table className="w-full min-w-[880px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                    <th className="py-3 pr-4">Producto / Marca</th>
                    <th className="px-3 py-3 text-right">Físico</th>
                    <th className="px-3 py-3 text-right">Reserv. Online</th>
                    <th className="px-3 py-3 text-right">En Feria</th>
                    <th className="px-3 py-3 text-right">Disponible</th>
                    <th className="px-3 py-3 text-right">Costo / Venta</th>
                    <th className="px-3 py-3">Vencimiento</th>
                    <th className="py-3 pl-3 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredSKUs.map((sku) => {
                    const minThreshold = effectiveMin(sku);
                    const isLow = sku.stockDisponible <= minThreshold;
                    const daysExp = daysUntil(sku.expiresAt);
                    const isExpiringSoon = daysExp !== null && daysExp <= settings.expirationAlertDays;

                    return (
                      <tr key={sku.id} className="hover:bg-slate-50/80">
                        <td className="py-3.5 pr-4">
                          <div className="font-medium text-slate-900">
                            {sku.brand} · {sku.name}
                          </div>
                          <div className="mt-0.5 text-xs text-slate-500">
                            <span>{sku.flavor}</span>
                            <span className="mx-1.5" aria-hidden="true">·</span>
                            <span>{sku.weightGrams}g</span>
                            <span className="mx-1.5" aria-hidden="true">·</span>
                            <span className="font-mono">{sku.skuCode}</span>
                          </div>
                        </td>

                        <td className="px-3 py-3.5 text-right font-mono text-slate-700 tabular-nums">
                          {sku.stockFisico}
                        </td>
                        <td className="px-3 py-3.5 text-right font-mono text-amber-700 tabular-nums">
                          {sku.stockReservadoOnline}
                        </td>
                        <td className="px-3 py-3.5 text-right font-mono text-slate-700 tabular-nums">
                          {sku.stockEnFeria}
                        </td>
                        <td className="px-3 py-3.5 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5 font-mono font-semibold tabular-nums">
                            {isLow && <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />}
                            <span className={isLow ? 'text-amber-700' : 'text-emerald-700'}>
                              {sku.stockDisponible}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-400 tabular-nums">Mín {minThreshold}</div>
                        </td>

                        <td className="px-3 py-3.5 text-right font-mono tabular-nums">
                          <div className="font-medium text-slate-900">{formatCLP(sku.salePriceCLP)}</div>
                          <div className="text-xs text-slate-400">Costo {formatCLP(sku.unitCostCLP)}</div>
                        </td>

                        <td className="px-3 py-3.5 text-xs tabular-nums">
                          <div className={isExpiringSoon ? 'font-semibold text-red-700' : 'text-slate-600'}>
                            {formatShortDate(sku.expiresAt)}
                          </div>
                          {daysExp !== null && (
                            <div className="text-[11px] text-slate-400">
                              {daysExp <= 0 ? 'Vencido' : `en ${daysExp} días`}
                            </div>
                          )}
                        </td>

                        <td className="py-3.5 pl-3 text-right whitespace-nowrap">
                          {rowDeleteConfirmId === sku.id ? (
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                disabled={deletingSkuId === sku.id}
                                onClick={() => void handleArchiveSKU(sku.id, false)}
                                className="h-10 rounded-lg bg-red-600 px-3 text-xs font-semibold text-white hover:bg-red-700"
                              >
                                {deletingSkuId === sku.id ? '...' : 'Sí, borrar'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setRowDeleteConfirmId(null)}
                                className="h-10 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-600"
                              >
                                No
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setAdjustTarget(sku);
                                  setAdjustDelta(24);
                                  setAdjustReason('Reposición proveedor');
                                  setAdjustError(null);
                                }}
                                className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                              >
                                <SlidersHorizontal className="h-3.5 w-3.5 text-slate-500" />
                                <span>Stock</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditModal(sku)}
                                className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                                aria-label={`Editar ${sku.name}`}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setRowDeleteError(null);
                                  setRowDeleteConfirmId(sku.id);
                                }}
                                className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-red-600 hover:bg-red-50"
                                aria-label={`Eliminar ${sku.name}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : (
        /* Kardex de Movimientos */
        <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1 sm:max-w-sm">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                inputMode="search"
                value={kardexSearch}
                onChange={(e) => setKardexSearch(e.target.value)}
                placeholder="Buscar en Kardex por producto, nota o usuario..."
                className="h-11 w-full rounded-lg border border-slate-300 bg-white pl-10 pr-9 text-sm focus:border-emerald-600 focus:outline-none"
              />
              {kardexSearch && (
                <button
                  type="button"
                  onClick={() => setKardexSearch('')}
                  aria-label="Limpiar búsqueda Kardex"
                  className="absolute right-2 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            <select
              aria-label="Filtrar por tipo de movimiento"
              value={kardexType}
              onChange={(e) => setKardexType(e.target.value)}
              className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700"
            >
              <option value="all">Todos los movimientos</option>
              {Object.entries(MOVEMENT_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          {filteredMovements.length === 0 ? (
            <p className="py-10 text-center text-sm text-slate-500">
              No hay movimientos registrados con ese filtro.
            </p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[780px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 font-semibold text-slate-500">
                    <th className="py-2.5 pr-3">Fecha / Hora</th>
                    <th className="px-3 py-2.5">Movimiento</th>
                    <th className="px-3 py-2.5">Producto</th>
                    <th className="px-3 py-2.5 text-right">Físico</th>
                    <th className="px-3 py-2.5 text-right">Online</th>
                    <th className="px-3 py-2.5 text-right">Feria</th>
                    <th className="py-2.5 pl-3">Detalle / Responsable</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredMovements.map((m) => (
                    <tr key={m.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 pr-3 font-mono text-slate-500 tabular-nums whitespace-nowrap">
                        {formatDateTime(m.createdAt)}
                      </td>
                      <td className="px-3 py-2.5 font-medium text-slate-800 whitespace-nowrap">
                        {MOVEMENT_LABELS[m.movementType] || m.movementType}
                      </td>
                      <td className="px-3 py-2.5 text-slate-800">{m.skuName}</td>
                      <td className={`px-3 py-2.5 text-right font-mono font-semibold tabular-nums ${m.deltaFisico > 0 ? 'text-emerald-700' : m.deltaFisico < 0 ? 'text-red-700' : 'text-slate-400'}`}>
                        {m.deltaFisico > 0 ? `+${m.deltaFisico}` : m.deltaFisico}
                      </td>
                      <td className={`px-3 py-2.5 text-right font-mono tabular-nums ${m.deltaOnline !== 0 ? 'font-semibold text-amber-700' : 'text-slate-400'}`}>
                        {m.deltaOnline > 0 ? `+${m.deltaOnline}` : m.deltaOnline}
                      </td>
                      <td className={`px-3 py-2.5 text-right font-mono tabular-nums ${m.deltaFeria !== 0 ? 'font-semibold text-slate-800' : 'text-slate-400'}`}>
                        {m.deltaFeria > 0 ? `+${m.deltaFeria}` : m.deltaFeria}
                      </td>
                      <td className="py-2.5 pl-3 text-slate-600">
                        <div>{m.note}</div>
                        {m.actorEmail && (
                          <div className="font-mono text-[11px] text-slate-400">{m.actorEmail}</div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Modal: Ajustar Stock */}
      {adjustTarget && (
        <div
          onClick={() => !savingAdjust && setAdjustTarget(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Ajustar stock físico</h3>
                <p className="mt-1 text-xs text-slate-500">
                  {adjustTarget.brand} · {adjustTarget.name} ({adjustTarget.flavor})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAdjustTarget(null)}
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleAdjustSubmit} className="mt-5 space-y-4">
              <div className="grid grid-cols-3 gap-3 rounded-lg bg-slate-50 p-3 text-center text-xs">
                <div>
                  <div className="text-slate-500">Físico actual</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                    {adjustTarget.stockFisico}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Bloqueado</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-amber-700 tabular-nums">
                    {adjustTarget.stockReservadoOnline + adjustTarget.stockEnFeria}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Disponible</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-emerald-700 tabular-nums">
                    {adjustTarget.stockDisponible}
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700">
                  Variación de unidades (positivo = ingreso, negativo = merma)
                </label>
                <div className="mt-2 flex items-center gap-2">
                  {[-10, -1, +12, +24, +48].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setAdjustDelta(preset)}
                      className={`min-h-[44px] flex-1 rounded-lg border text-xs font-mono font-semibold ${
                        adjustDelta === preset
                          ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {preset > 0 ? `+${preset}` : preset}
                    </button>
                  ))}
                </div>
                <input
                  type="number"
                  required
                  value={adjustDelta}
                  onChange={(e) => setAdjustDelta(parseInt(e.target.value, 10) || 0)}
                  className="mt-2 min-h-[44px] w-full rounded-lg border border-slate-300 px-3.5 font-mono text-sm text-slate-900"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700">Motivo</label>
                <input
                  type="text"
                  required
                  value={adjustReason}
                  onChange={(e) => setAdjustReason(e.target.value)}
                  className="mt-1.5 min-h-[44px] w-full rounded-lg border border-slate-300 px-3.5 text-sm text-slate-900"
                />
              </div>

              {adjustError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {adjustError}
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setAdjustTarget(null)}
                  className="min-h-[44px] rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingAdjust || adjustDelta === 0}
                  className="min-h-[44px] rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  {savingAdjust ? 'Guardando...' : 'Aplicar ajuste'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Crear / Editar / Archivar SKU */}
      {showSKUModal && (
        <div
          onClick={() => !savingSKU && setShowSKUModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white p-6"
          >
            <div className="flex items-start justify-between gap-4">
              <h3 className="text-base font-semibold text-slate-900">
                {editingSKUId ? 'Editar SKU' : 'Agregar nuevo SKU al catálogo'}
              </h3>
              <button
                type="button"
                onClick={() => setShowSKUModal(false)}
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveSKU} className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700">Código SKU</label>
                <input
                  type="text"
                  required
                  disabled={Boolean(editingSKUId)}
                  placeholder="Ej. MIZ-CHIA-30"
                  value={skuForm.skuCode}
                  onChange={(e) => setSkuForm({ ...skuForm, skuCode: e.target.value })}
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 font-mono text-sm disabled:bg-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Marca</label>
                <input
                  type="text"
                  required
                  value={skuForm.brand}
                  onChange={(e) => setSkuForm({ ...skuForm, brand: e.target.value })}
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Nombre producto</label>
                <input
                  type="text"
                  required
                  value={skuForm.name}
                  onChange={(e) => setSkuForm({ ...skuForm, name: e.target.value })}
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Sabor / Variedad</label>
                <input
                  type="text"
                  required
                  value={skuForm.flavor}
                  onChange={(e) => setSkuForm({ ...skuForm, flavor: e.target.value })}
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Categoría</label>
                <input
                  type="text"
                  required
                  value={skuForm.category}
                  onChange={(e) => setSkuForm({ ...skuForm, category: e.target.value })}
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Gramaje (g)</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={skuForm.weightGrams}
                  onChange={(e) => setSkuForm({ ...skuForm, weightGrams: Number(e.target.value) })}
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  {editingSKUId ? `Stock físico (mín. ${editingLockedQty} bloqueado)` : 'Stock físico inicial'}
                </label>
                <input
                  type="number"
                  min={editingLockedQty}
                  required
                  value={skuForm.stockFisico}
                  onChange={(e) => setSkuForm({ ...skuForm, stockFisico: Number(e.target.value) })}
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Stock mínimo alerta</label>
                <input
                  type="number"
                  min={0}
                  required
                  value={skuForm.minStock}
                  onChange={(e) => setSkuForm({ ...skuForm, minStock: Number(e.target.value) })}
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Costo unitario (CLP)</label>
                <input
                  type="number"
                  min={0}
                  required
                  value={skuForm.unitCostCLP}
                  onChange={(e) => setSkuForm({ ...skuForm, unitCostCLP: Number(e.target.value) })}
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Precio venta (CLP)</label>
                <input
                  type="number"
                  min={100}
                  required
                  value={skuForm.salePriceCLP}
                  onChange={(e) => setSkuForm({ ...skuForm, salePriceCLP: Number(e.target.value) })}
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 font-mono text-sm"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700">Fecha vencimiento</label>
                <input
                  type="date"
                  required
                  value={skuForm.expiresAt}
                  onChange={(e) => setSkuForm({ ...skuForm, expiresAt: e.target.value })}
                  className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 font-mono text-sm"
                />
              </div>

              {skuError && (
                <div className="sm:col-span-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {skuError}
                </div>
              )}

              <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-3 pt-2">
                {editingSKUId ? (
                  confirmArchiveId === editingSKUId ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleArchiveSKU(editingSKUId, modalForceDelete)}
                        disabled={savingSKU}
                        className="min-h-[44px] rounded-lg bg-red-600 px-3 text-xs font-semibold text-white"
                      >
                        {modalForceDelete ? 'Forzar eliminación' : 'Confirmar eliminación'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmArchiveId(null);
                          setModalForceDelete(false);
                        }}
                        className="min-h-[44px] rounded-lg border border-slate-200 px-3 text-xs"
                      >
                        Cancelar
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmArchiveId(editingSKUId)}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-red-200 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Eliminar SKU</span>
                    </button>
                  )
                ) : (
                  <span />
                )}

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setShowSKUModal(false)}
                    className="min-h-[44px] rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={savingSKU}
                    className="min-h-[44px] rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                  >
                    {savingSKU ? 'Guardando...' : editingSKUId ? 'Guardar cambios' : 'Guardar SKU'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {showExcelImport && (
        <ExcelImportModal
          skus={skus}
          settings={settings}
          onClose={() => setShowExcelImport(false)}
          onImported={onRefresh}
        />
      )}
    </div>
  );
};
