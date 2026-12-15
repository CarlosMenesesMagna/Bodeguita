import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  downloadInventoryExcelTemplate,
  evaluateImportRows,
  inferColumnMapping,
  parseInventorySpreadsheetFile,
  SKU_FIELD_SPECS,
  type ColumnMapping,
  type ExcelImportMode,
  type ImportDefaultsConfig,
  type ParsedSpreadsheetWorkbook,
  type SKUImportField,
} from '../lib/excelInventory';
import { formatCLP } from '../lib/format';
import type { SKU, SystemSettings } from '../types';

interface ExcelImportModalProps {
  skus: SKU[];
  settings: SystemSettings;
  onClose: () => void;
  onImported: () => Promise<void>;
}

interface BulkImportServerResult {
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  totalUnitsDelta: number;
}

const DEFAULT_CONFIG: ImportDefaultsConfig = {
  autoGenerateSkuCode: true,
  defaultCategory: 'Snack saludable',
  defaultFlavor: 'Original',
  defaultWeightGrams: 35,
  defaultMinStock: 20,
  defaultExpirationDays: 150,
};

export const ExcelImportModal: React.FC<ExcelImportModalProps> = ({
  skus,
  settings,
  onClose,
  onImported,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [parsingFile, setParsingFile] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [workbook, setWorkbook] = useState<ParsedSpreadsheetWorkbook | null>(null);
  const [selectedSheetIdx, setSelectedSheetIdx] = useState(0);
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [mode, setMode] = useState<ExcelImportMode>('upsert_add');
  const [defaults, setDefaults] = useState<ImportDefaultsConfig>({
    ...DEFAULT_CONFIG,
    defaultMinStock: settings.globalMinStockThreshold || 20,
  });
  const [previewFilter, setPreviewFilter] = useState<'all' | 'valid' | 'error'>('all');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<BulkImportServerResult | null>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [submitting, onClose]);

  const activeTable = workbook ? workbook.sheets[selectedSheetIdx] ?? workbook.sheets[0] : null;

  const evaluatedRows = useMemo(() => {
    if (!activeTable || !mapping) return [];
    return evaluateImportRows({
      table: activeTable,
      mapping,
      mode,
      existingSkus: skus,
      defaults,
    });
  }, [activeTable, mapping, mode, skus, defaults]);

  const summary = useMemo(() => {
    let creates = 0;
    let updates = 0;
    let skips = 0;
    let errors = 0;
    let totalIncomingUnits = 0;

    for (const row of evaluatedRows) {
      if (row.action === 'create') {
        creates += 1;
        totalIncomingUnits += row.importedStock;
      } else if (row.action === 'update') {
        updates += 1;
        totalIncomingUnits += row.importedStock;
      } else if (row.action === 'skip') {
        skips += 1;
      } else {
        errors += 1;
      }
    }

    return {
      total: evaluatedRows.length,
      validCount: creates + updates,
      creates,
      updates,
      skips,
      errors,
      totalIncomingUnits,
    };
  }, [evaluatedRows]);

  const visiblePreviewRows = useMemo(() => {
    if (previewFilter === 'error') return evaluatedRows.filter((r) => r.action === 'error');
    if (previewFilter === 'valid') return evaluatedRows.filter((r) => r.action !== 'error');
    return evaluatedRows;
  }, [evaluatedRows, previewFilter]);

  const handleFileSelected = async (file: File) => {
    setParseError(null);
    setSubmitError(null);
    setImportResult(null);
    setParsingFile(true);
    try {
      const parsed = await parseInventorySpreadsheetFile(file);
      setWorkbook(parsed);
      setSelectedSheetIdx(0);
      setMapping(inferColumnMapping(parsed.sheets[0].headers));
      setPreviewFilter('all');
    } catch (err) {
      setParseError(
        err instanceof Error ? err.message : 'No se pudo leer el archivo seleccionado.'
      );
    } finally {
      setParsingFile(false);
    }
  };

  const handleSheetChange = (nextIdx: number) => {
    if (!workbook) return;
    const sheet = workbook.sheets[nextIdx];
    if (!sheet) return;
    setSelectedSheetIdx(nextIdx);
    setMapping(inferColumnMapping(sheet.headers));
    setSubmitError(null);
  };

  const handleMappingChange = (field: SKUImportField, colIdx: number | null) => {
    if (!mapping) return;
    setMapping({ ...mapping, [field]: colIdx });
    setSubmitError(null);
  };

  const handleConfirmImport = async () => {
    const validRows = evaluatedRows.filter((r) => r.action === 'create' || r.action === 'update');
    if (validRows.length === 0) {
      setSubmitError('No hay filas válidas listas para importar.');
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const payload = {
        mode,
        fileName: workbook?.fileName || 'inventario.xlsx',
        rows: validRows.map((r) => ({
          rowNumber: r.rowNumber,
          skuCode: r.skuCode,
          brand: r.brand,
          name: r.name,
          flavor: r.flavor,
          weightGrams: r.weightGrams,
          category: r.category,
          stockFisico: r.importedStock,
          minStock: r.minStock,
          unitCostCLP: r.unitCostCLP,
          salePriceCLP: r.salePriceCLP,
          expiresAt: r.expiresAt,
        })),
      };

      const res = await apiRequest<BulkImportServerResult>('/api/skus/import', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setImportResult(res);
      await onImported();
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Ocurrió un error al importar el inventario.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const resetWorkbook = () => {
    setWorkbook(null);
    setMapping(null);
    setParseError(null);
    setSubmitError(null);
    setImportResult(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-3 backdrop-blur-xs sm:p-5"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="excel-import-title"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4 sm:px-6">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 shrink-0">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div>
              <h2 id="excel-import-title" className="text-base font-semibold text-slate-900">
                Importación Masiva desde Excel o CSV
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Carga productos nuevos o repón stock existente mapeando tus columnas y validando cada SKU antes de guardar.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-40 shrink-0"
            aria-label="Cerrar importación Excel"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6">
          {importResult ? (
            <div className="mx-auto max-w-xl space-y-5 py-6 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
                <CheckCircle2 className="h-6 w-6" />
              </div>
              <div>
                <h3 className="text-lg font-semibold text-slate-900">
                  Inventario actualizado correctamente
                </h3>
                <p className="mt-1 text-xs text-slate-500">
                  Archivo procesado en una transacción atómica y registrado en el historial Kardex.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3 border-y border-slate-200 py-4 text-center sm:grid-cols-4">
                <div>
                  <div className="text-[11px] text-slate-500">SKUs creados</div>
                  <div className="mt-1 font-mono text-xl font-bold text-emerald-700 tabular-nums">
                    {importResult.createdCount}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Actualizados</div>
                  <div className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
                    {importResult.updatedCount}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Omitidos</div>
                  <div className="mt-1 font-mono text-xl font-bold text-slate-500 tabular-nums">
                    {importResult.skippedCount}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Unidades netas</div>
                  <div className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
                    {importResult.totalUnitsDelta > 0
                      ? `+${importResult.totalUnitsDelta}`
                      : importResult.totalUnitsDelta}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={resetWorkbook}
                  className="min-h-[44px] rounded-lg border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cargar otro archivo
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[44px] rounded-lg bg-emerald-600 px-5 text-xs font-semibold text-white hover:bg-emerald-700"
                >
                  Volver al Inventario
                </button>
              </div>
            </div>
          ) : !workbook || !activeTable || !mapping ? (
            <div className="space-y-5">
              {/* Banner plantilla */}
              <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="text-xs text-slate-700">
                  <p className="font-semibold text-slate-900">
                    ¿No tienes una planilla armada todavía?
                  </p>
                  <p className="mt-0.5 text-slate-500">
                    Descarga nuestra plantilla oficial Excel (.xlsx) con las columnas recomendadas y ejemplos de colaciones.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void downloadInventoryExcelTemplate(settings)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-800 hover:bg-slate-100 whitespace-nowrap shrink-0"
                >
                  <Download className="h-4 w-4 text-emerald-700" />
                  <span>Descargar plantilla (.xlsx)</span>
                </button>
              </div>

              {/* Dropzone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  const dropped = e.dataTransfer.files?.[0];
                  if (dropped) void handleFileSelected(dropped);
                }}
                className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-12 text-center transition-colors ${
                  dragging
                    ? 'border-emerald-500 bg-emerald-50/70'
                    : 'border-slate-300 bg-white hover:border-slate-400'
                }`}
              >
                <Upload className="h-8 w-8 text-emerald-600" />
                <p className="mt-3 text-sm font-semibold text-slate-900">
                  Arrastra tu archivo Excel aquí o búscalo en tu equipo
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Compatible con libros Excel (.xlsx) y planillas CSV · hasta 500 filas por carga
                </p>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.csv,.tsv"
                  className="hidden"
                  onChange={(e) => {
                    const selected = e.target.files?.[0];
                    if (selected) void handleFileSelected(selected);
                  }}
                />

                <button
                  type="button"
                  disabled={parsingFile}
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-5 inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-emerald-600 px-5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  <Upload className="h-4 w-4" />
                  <span>{parsingFile ? 'Leyendo archivo...' : 'Seleccionar archivo Excel'}</span>
                </button>
              </div>

              {parseError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{parseError}</span>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-6">
              {/* Archivo cargado + selector hoja + modo de carga */}
              <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 lg:flex-row lg:items-center lg:justify-between">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-mono font-semibold text-slate-900">{workbook.fileName}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{activeTable.rows.length} filas detectadas</span>
                    <button
                      type="button"
                      onClick={resetWorkbook}
                      className="inline-flex items-center gap-1 font-semibold text-emerald-700 hover:underline"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>Cambiar archivo</span>
                    </button>
                  </div>

                  {workbook.sheets.length > 1 && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <label htmlFor="sheet-select" className="text-xs font-medium text-slate-600">
                        Hoja del libro:
                      </label>
                      <select
                        id="sheet-select"
                        value={selectedSheetIdx}
                        onChange={(e) => handleSheetChange(Number(e.target.value))}
                        className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-800"
                      >
                        {workbook.sheets.map((s, idx) => (
                          <option key={s.sheetName} value={idx}>
                            {s.sheetName} ({s.rows.length} filas)
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                {/* Modo de conflicto */}
                <div>
                  <div className="mb-1 text-[11px] font-medium text-slate-500">
                    Si el Código SKU ya existe en bodega:
                  </div>
                  <div className="inline-flex flex-wrap rounded-lg bg-slate-100 p-1">
                    {(
                      [
                        ['upsert_add', 'Sumar stock al actual'],
                        ['upsert_replace', 'Reemplazar stock exacto'],
                        ['create_only', 'Omitir existentes'],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setMode(key)}
                        className={`min-h-[36px] rounded-md px-3 text-xs font-medium transition-colors whitespace-nowrap ${
                          mode === key
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Mapeo de columnas + valores por defecto */}
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                <section className="lg:col-span-8">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-slate-900">
                      1. Mapeo de Columnas del Excel
                    </h3>
                    <span className="text-[11px] text-slate-500">
                      Los campos con * son obligatorios
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {SKU_FIELD_SPECS.map((spec) => {
                      const mappedCol = mapping[spec.field];
                      return (
                        <div
                          key={spec.field}
                          className="flex flex-col gap-1 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5"
                        >
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-semibold text-slate-800">
                              {spec.label}
                              {spec.required && <span className="text-red-600"> *</span>}
                            </span>
                            <span className="text-slate-400">{spec.hint}</span>
                          </div>
                          <select
                            aria-label={`Columna para ${spec.label}`}
                            value={mappedCol === null ? '' : String(mappedCol)}
                            onChange={(e) =>
                              handleMappingChange(
                                spec.field,
                                e.target.value === '' ? null : Number(e.target.value)
                              )
                            }
                            className="min-h-[38px] w-full rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-800"
                          >
                            <option value="">— No incluida / usar valor por defecto —</option>
                            {activeTable.headers.map((header, idx) => (
                              <option key={`${header}-${idx}`} value={idx}>
                                Col {idx + 1}: {header}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    })}
                  </div>
                </section>

                {/* Valores por defecto */}
                <section className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 lg:col-span-4">
                  <h3 className="text-xs font-semibold text-slate-900">
                    2. Valores por defecto si faltan celdas
                  </h3>

                  <label className="flex min-h-[36px] cursor-pointer items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={defaults.autoGenerateSkuCode}
                      onChange={(e) =>
                        setDefaults({ ...defaults, autoGenerateSkuCode: e.target.checked })
                      }
                      className="h-4 w-4 rounded border-slate-300 text-emerald-600"
                    />
                    <span>Autogenerar Código SKU si falta en la fila</span>
                  </label>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600">
                        Categoría base
                      </label>
                      <input
                        type="text"
                        value={defaults.defaultCategory}
                        onChange={(e) =>
                          setDefaults({ ...defaults, defaultCategory: e.target.value })
                        }
                        className="mt-1 min-h-[38px] w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600">
                        Sabor base
                      </label>
                      <input
                        type="text"
                        value={defaults.defaultFlavor}
                        onChange={(e) =>
                          setDefaults({ ...defaults, defaultFlavor: e.target.value })
                        }
                        className="mt-1 min-h-[38px] w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600">
                        Gramaje (g)
                      </label>
                      <input
                        type="number"
                        min={1}
                        value={defaults.defaultWeightGrams}
                        onChange={(e) =>
                          setDefaults({
                            ...defaults,
                            defaultWeightGrams: Math.max(1, Number(e.target.value) || 35),
                          })
                        }
                        className="mt-1 min-h-[38px] w-full rounded-md border border-slate-300 bg-white px-2.5 font-mono text-xs tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600">
                        Stock mín.
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={defaults.defaultMinStock}
                        onChange={(e) =>
                          setDefaults({
                            ...defaults,
                            defaultMinStock: Math.max(0, Number(e.target.value) || 0),
                          })
                        }
                        className="mt-1 min-h-[38px] w-full rounded-md border border-slate-300 bg-white px-2.5 font-mono text-xs tabular-nums"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600">
                      Vencimiento por defecto (días desde hoy)
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={defaults.defaultExpirationDays}
                      onChange={(e) =>
                        setDefaults({
                          ...defaults,
                          defaultExpirationDays: Math.max(1, Number(e.target.value) || 120),
                        })
                      }
                      className="mt-1 min-h-[38px] w-full rounded-md border border-slate-300 bg-white px-2.5 font-mono text-xs tabular-nums"
                    />
                  </div>
                </section>
              </div>

              {/* Resumen de validación + tabla vista previa */}
              <section className="space-y-3 border-t border-slate-200 pt-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums">
                    <span className="font-semibold text-slate-900">
                      Vista Previa de Carga ({summary.total} filas)
                    </span>
                    <span aria-hidden="true" className="text-slate-300">
                      ·
                    </span>
                    <span className="font-mono font-semibold text-emerald-700">
                      {summary.creates} nuevos
                    </span>
                    <span aria-hidden="true" className="text-slate-300">
                      ·
                    </span>
                    <span className="font-mono font-semibold text-slate-700">
                      {summary.updates} actualizarán
                    </span>
                    {summary.skips > 0 && (
                      <>
                        <span aria-hidden="true" className="text-slate-300">
                          ·
                        </span>
                        <span className="font-mono text-slate-500">
                          {summary.skips} omitidos
                        </span>
                      </>
                    )}
                    {summary.errors > 0 && (
                      <>
                        <span aria-hidden="true" className="text-slate-300">
                          ·
                        </span>
                        <span className="font-mono font-semibold text-red-700">
                          {summary.errors} con error
                        </span>
                      </>
                    )}
                  </div>

                  <div className="inline-flex rounded-lg bg-slate-100 p-1">
                    {(
                      [
                        ['all', `Todas (${summary.total})`],
                        ['valid', `Válidas (${summary.validCount})`],
                        ['error', `Con error (${summary.errors})`],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setPreviewFilter(key)}
                        className={`min-h-[34px] rounded-md px-3 text-xs font-medium whitespace-nowrap ${
                          previewFilter === key
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="max-h-72 overflow-auto rounded-xl border border-slate-200">
                  <table className="w-full min-w-[820px] border-collapse text-left text-xs">
                    <thead className="sticky top-0 bg-slate-50">
                      <tr className="border-b border-slate-200 font-semibold text-slate-500">
                        <th className="px-3 py-2.5">Fila</th>
                        <th className="px-3 py-2.5">Acción</th>
                        <th className="px-3 py-2.5">Código SKU</th>
                        <th className="px-3 py-2.5">Marca / Producto · Sabor</th>
                        <th className="px-3 py-2.5 text-right">Stock carga → final</th>
                        <th className="px-3 py-2.5 text-right">Costo / Venta</th>
                        <th className="px-3 py-2.5">Vencimiento</th>
                        <th className="px-3 py-2.5">Estado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {visiblePreviewRows.slice(0, 120).map((row) => (
                        <tr
                          key={`${row.rowNumber}-${row.skuCode}`}
                          className={row.action === 'error' ? 'bg-red-50/50' : 'hover:bg-slate-50/70'}
                        >
                          <td className="px-3 py-2 font-mono text-slate-500 tabular-nums">
                            #{row.rowNumber}
                          </td>
                          <td className="px-3 py-2 font-semibold whitespace-nowrap">
                            {row.action === 'create' && (
                              <span className="text-emerald-700">Crear</span>
                            )}
                            {row.action === 'update' && (
                              <span className="text-slate-800">Actualizar</span>
                            )}
                            {row.action === 'skip' && (
                              <span className="text-slate-400">Omitir</span>
                            )}
                            {row.action === 'error' && (
                              <span className="text-red-700">Error</span>
                            )}
                          </td>
                          <td className="px-3 py-2 font-mono text-slate-800">{row.skuCode || '—'}</td>
                          <td className="px-3 py-2">
                            <div className="font-medium text-slate-900">
                              {row.brand || '—'} · {row.name || '—'}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {row.flavor} · {row.weightGrams}g · {row.category}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                            {row.action === 'update' && row.existingSku ? (
                              <span>
                                {mode === 'upsert_add'
                                  ? `+${row.importedStock}`
                                  : `${row.existingSku.stockFisico}`}{' '}
                                → <strong className="text-slate-900">{row.resultingStock} u.</strong>
                              </span>
                            ) : (
                              <span className="font-semibold text-slate-900">
                                {row.importedStock} u.
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                            <div className="font-medium text-slate-900">
                              {formatCLP(row.salePriceCLP)}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              Costo {formatCLP(row.unitCostCLP)}
                            </div>
                          </td>
                          <td className="px-3 py-2 font-mono text-slate-600 tabular-nums whitespace-nowrap">
                            {row.expiresAt}
                          </td>
                          <td className="px-3 py-2">
                            {row.errors.length > 0 ? (
                              <span className="text-red-700 font-medium">
                                {row.errors.join(' · ')}
                              </span>
                            ) : (
                              <span className="text-emerald-700">Listo</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {visiblePreviewRows.length > 120 && (
                  <p className="text-[11px] text-slate-500">
                    Mostrando las primeras 120 filas en vista previa. Todas las {summary.validCount} filas válidas se enviarán al confirmar.
                  </p>
                )}

                {summary.errors > 0 && summary.validCount > 0 && (
                  <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                    <AlertTriangle className="mt-0.5 h-4 w-4 text-amber-600 shrink-0" />
                    <span>
                      Hay <strong>{summary.errors}</strong> fila(s) con errores que serán omitidas automáticamente si importas ahora. Corrige tu Excel si deseas cargarlas todas juntas.
                    </span>
                  </div>
                )}

                {submitError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700"
                  >
                    {submitError}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>

        {/* Footer */}
        {!importResult && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3.5 sm:px-6">
            <div className="text-xs text-slate-500 tabular-nums">
              {workbook
                ? `${summary.validCount} SKUs listos · +${summary.totalIncomingUnits} unidades a ingresar`
                : 'Formato recomendado: .xlsx o .csv UTF-8'}
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="min-h-[44px] rounded-lg border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Cancelar
              </button>
              {workbook && (
                <button
                  type="button"
                  disabled={submitting || summary.validCount === 0}
                  onClick={() => void handleConfirmImport()}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-emerald-600 px-5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>
                    {submitting
                      ? 'Importando inventario...'
                      : `Importar ${summary.validCount} SKU(s) válidos`}
                  </span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
