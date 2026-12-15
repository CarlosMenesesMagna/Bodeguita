import type { CellValue } from 'read-excel-file/browser';
import type { SKU, SystemSettings } from '../types';

export type ExcelImportMode = 'upsert_add' | 'upsert_replace' | 'create_only';

export type SKUImportField =
  | 'skuCode'
  | 'brand'
  | 'name'
  | 'flavor'
  | 'weightGrams'
  | 'category'
  | 'stockFisico'
  | 'minStock'
  | 'unitCostCLP'
  | 'salePriceCLP'
  | 'expiresAt';

export type ColumnMapping = Record<SKUImportField, number | null>;

export type SpreadsheetCell = CellValue | null;

export interface ParsedSheetTable {
  sheetName: string;
  headers: string[];
  rows: SpreadsheetCell[][];
}

export interface ParsedSpreadsheetWorkbook {
  fileName: string;
  sheets: ParsedSheetTable[];
}

export interface ImportDefaultsConfig {
  autoGenerateSkuCode: boolean;
  defaultCategory: string;
  defaultFlavor: string;
  defaultWeightGrams: number;
  defaultMinStock: number;
  defaultExpirationDays: number;
}

export interface EvaluatedImportRow {
  rowNumber: number;
  action: 'create' | 'update' | 'skip' | 'error';
  errors: string[];
  existingSku: SKU | null;
  skuCode: string;
  brand: string;
  name: string;
  flavor: string;
  weightGrams: number;
  category: string;
  importedStock: number;
  resultingStock: number;
  minStock: number;
  unitCostCLP: number;
  salePriceCLP: number;
  expiresAt: string;
}

export const SKU_FIELD_SPECS: Array<{
  field: SKUImportField;
  label: string;
  required: boolean;
  hint: string;
}> = [
  { field: 'skuCode', label: 'Código SKU', required: false, hint: 'Vacío = autogenerar' },
  { field: 'brand', label: 'Marca', required: true, hint: 'Ej. Mizo, Tika' },
  { field: 'name', label: 'Producto', required: true, hint: 'Ej. Barra Proteica' },
  { field: 'flavor', label: 'Sabor / Variedad', required: false, hint: 'Defecto: Original' },
  { field: 'weightGrams', label: 'Gramaje (g)', required: false, hint: 'Defecto: 35g' },
  { field: 'category', label: 'Categoría', required: false, hint: 'Ej. Colación dulce' },
  { field: 'stockFisico', label: 'Stock / Cantidad', required: false, hint: 'Unidades a cargar' },
  { field: 'minStock', label: 'Stock Mínimo', required: false, hint: 'Alerta reposición' },
  { field: 'unitCostCLP', label: 'Costo Unitario CLP', required: false, hint: 'Costo neto/bruto' },
  { field: 'salePriceCLP', label: 'Precio Venta CLP', required: true, hint: 'Mínimo $100' },
  { field: 'expiresAt', label: 'Vencimiento', required: false, hint: 'DD/MM/AAAA o AAAA-MM-DD' },
];

const HEADER_SYNONYMS: Record<SKUImportField, string[]> = {
  skuCode: ['codigo sku', 'sku', 'cod sku', 'codigo', 'cod', 'sku code', 'skucode', 'code', 'ean'],
  brand: ['marca', 'brand', 'linea', 'fabricante'],
  name: ['producto', 'nombre producto', 'nombre', 'articulo', 'descripcion', 'item', 'product', 'name'],
  flavor: ['sabor', 'variedad', 'sabor variedad', 'flavor', 'tipo'],
  weightGrams: ['gramaje g', 'gramaje', 'peso g', 'peso', 'gramos', 'gr', 'weight', 'weightgrams'],
  category: ['categoria', 'category', 'rubro', 'familia'],
  stockFisico: ['stock fisico', 'stock', 'cantidad', 'unidades', 'qty', 'inventario', 'fisico', 'ingreso'],
  minStock: ['stock minimo', 'minimo', 'stock min', 'minstock', 'alerta minimo', 'min'],
  unitCostCLP: ['costo unitario clp', 'costo unitario', 'costo', 'costo clp', 'precio costo', 'unitcostclp', 'cost'],
  salePriceCLP: ['precio venta clp', 'precio venta', 'precio', 'pvp', 'valor venta', 'venta', 'salepriceclp', 'price'],
  expiresAt: ['vencimiento', 'fecha vencimiento', 'fecha de vencimiento', 'vto', 'caducidad', 'expiresat', 'expiry'],
};

function normalizeHeaderText(raw: SpreadsheetCell): string {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function sanitizeCellText(raw: SpreadsheetCell): string {
  if (raw === null || raw === undefined) return '';
  if (raw instanceof Date) return formatUtcDateYMD(raw);
  return String(raw)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/^[=+\-@]+/, '')
    .trim();
}

function formatUtcDateYMD(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isValidYMD(ymd: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return false;
  const [y, m, d] = ymd.split('-').map(Number);
  if (y < 2000 || y > 2100) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function parseSpreadsheetNumber(raw: SpreadsheetCell): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (raw instanceof Date || typeof raw === 'boolean') return null;

  let text = String(raw).trim();
  if (!text) return null;
  // Strip CLP currency symbols, units ("g", "u.", "kg") and spaces
  text = text.replace(/CLP|\$|u\.|grs?|g\b/gi, '').replace(/\s+/g, '');

  // Chilean thousands dots (e.g. "1.490" or "12.500")
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(text)) {
    text = text.replace(/\./g, '').replace(',', '.');
  } else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) {
    text = text.replace(/,/g, '');
  } else if (/^-?\d+,\d+$/.test(text)) {
    text = text.replace(',', '.');
  }

  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseSpreadsheetDate(raw: SpreadsheetCell): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return formatUtcDateYMD(raw);
  }
  if (typeof raw === 'number' && raw > 20000 && raw < 90000) {
    // Excel serial date number (1900 epoch with 1900-02-29 bug -> 1899-12-30 UTC)
    const utcMs = Date.UTC(1899, 11, 30) + Math.round(raw) * 86400 * 1000;
    const ymd = formatUtcDateYMD(new Date(utcMs));
    return isValidYMD(ymd) ? ymd : null;
  }
  const text = String(raw).trim();
  if (!text) return null;

  const isoMatch = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ].*)?$/);
  if (isoMatch) {
    const ymd = `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
    return isValidYMD(ymd) ? ymd : null;
  }

  const latamMatch = text.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (latamMatch) {
    const day = latamMatch[1].padStart(2, '0');
    const month = latamMatch[2].padStart(2, '0');
    const rawYear = latamMatch[3];
    const year = rawYear.length === 2 ? `20${rawYear}` : rawYear;
    const ymd = `${year}-${month}-${day}`;
    return isValidYMD(ymd) ? ymd : null;
  }

  return null;
}

function parseDelimitedText(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/, 1)[0] || '';
  const semiCount = (firstLine.match(/;/g) || []).length;
  const commaCount = (firstLine.match(/,/g) || []).length;
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const delimiter = tabCount > semiCount && tabCount > commaCount ? '\t' : semiCount >= commaCount ? ';' : ',';

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          currentCell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentCell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentCell);
      currentCell = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i += 1;
      currentRow.push(currentCell);
      rows.push(currentRow);
      currentRow = [];
      currentCell = '';
    } else if (ch === '\n') {
      currentRow.push(currentCell);
      rows.push(currentRow);
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell);
    rows.push(currentRow);
  }

  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

function buildParsedTable(sheetName: string, rawRows: SpreadsheetCell[][]): ParsedSheetTable | null {
  const nonEmptyRows = rawRows.filter((row) =>
    row.some((cell) => cell !== null && cell !== undefined && String(cell).trim() !== '')
  );
  if (nonEmptyRows.length === 0) return null;

  // Detect header row among first 5 rows (highest count of recognized header tokens)
  let headerRowIdx = 0;
  let bestScore = -1;
  const allSynonyms = new Set(Object.values(HEADER_SYNONYMS).flat());

  for (let r = 0; r < Math.min(5, nonEmptyRows.length); r++) {
    let score = 0;
    for (const cell of nonEmptyRows[r]) {
      const norm = normalizeHeaderText(cell);
      if (!norm) continue;
      if (allSynonyms.has(norm)) score += 3;
      else if (Array.from(allSynonyms).some((syn) => norm.includes(syn) && syn.length >= 4)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      headerRowIdx = r;
    }
  }

  const headerRow = nonEmptyRows[headerRowIdx];
  const maxCols = Math.max(
    headerRow.length,
    ...nonEmptyRows.slice(headerRowIdx + 1).map((r) => r.length)
  );
  const headers = Array.from({ length: maxCols }, (_, idx) => {
    const val = sanitizeCellText(headerRow[idx]);
    return val || `Columna ${idx + 1}`;
  });
  const dataRows = nonEmptyRows.slice(headerRowIdx + 1);

  return {
    sheetName,
    headers,
    rows: dataRows,
  };
}

export async function parseInventorySpreadsheetFile(file: File): Promise<ParsedSpreadsheetWorkbook> {
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('El archivo supera el límite máximo de 5 MB.');
  }

  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith('.xls') && !lowerName.endsWith('.xlsx')) {
    throw new Error(
      'El formato antiguo (.xls) no es compatible directamente. Guárdalo en Excel como .xlsx o .csv UTF-8.'
    );
  }

  if (lowerName.endsWith('.csv') || lowerName.endsWith('.tsv') || lowerName.endsWith('.txt')) {
    const text = await file.text();
    const rawRows = parseDelimitedText(text);
    const table = buildParsedTable('CSV', rawRows);
    if (!table || table.rows.length === 0) {
      throw new Error('El archivo CSV no contiene filas de datos después de los encabezados.');
    }
    return { fileName: file.name, sheets: [table] };
  }

  if (!lowerName.endsWith('.xlsx')) {
    throw new Error('Formato no soportado. Sube un archivo Excel (.xlsx) o .csv.');
  }

  const { default: readExcelFile } = await import('read-excel-file/browser');
  const rawSheets = await readExcelFile(file);
  const parsedSheets: ParsedSheetTable[] = [];
  for (const s of rawSheets) {
    const table = buildParsedTable(s.sheet, s.data);
    if (table && table.rows.length > 0) {
      parsedSheets.push(table);
    }
  }

  if (parsedSheets.length === 0) {
    throw new Error('No se encontraron hojas con datos válidos dentro del archivo Excel.');
  }

  return {
    fileName: file.name,
    sheets: parsedSheets,
  };
}

export function inferColumnMapping(headers: string[]): ColumnMapping {
  const mapping: ColumnMapping = {
    skuCode: null,
    brand: null,
    name: null,
    flavor: null,
    weightGrams: null,
    category: null,
    stockFisico: null,
    minStock: null,
    unitCostCLP: null,
    salePriceCLP: null,
    expiresAt: null,
  };

  const normalizedHeaders = headers.map((h) => normalizeHeaderText(h));
  const usedCols = new Set<number>();

  // Pass 1: exact synonym matches
  for (const field of Object.keys(HEADER_SYNONYMS) as SKUImportField[]) {
    const synonyms = HEADER_SYNONYMS[field];
    const matchIdx = normalizedHeaders.findIndex(
      (h, idx) => !usedCols.has(idx) && synonyms.includes(h)
    );
    if (matchIdx !== -1) {
      mapping[field] = matchIdx;
      usedCols.add(matchIdx);
    }
  }

  // Pass 2: partial matches for unmapped fields
  for (const field of Object.keys(HEADER_SYNONYMS) as SKUImportField[]) {
    if (mapping[field] !== null) continue;
    const synonyms = HEADER_SYNONYMS[field];
    const matchIdx = normalizedHeaders.findIndex(
      (h, idx) =>
        !usedCols.has(idx) &&
        h.length > 0 &&
        synonyms.some((syn) => syn.length >= 4 && (h.includes(syn) || syn.includes(h)))
    );
    if (matchIdx !== -1) {
      mapping[field] = matchIdx;
      usedCols.add(matchIdx);
    }
  }

  return mapping;
}

function generateSkuCodeFromText(
  brand: string,
  name: string,
  flavor: string,
  weightGrams: number,
  usedInBatch: Set<string>
): string {
  const token = (val: string, len: number) =>
    val
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '')
      .slice(0, len) || 'X';

  const base = `${token(brand, 3)}-${token(name, 3)}-${token(flavor, 3)}-${weightGrams}`;
  if (!usedInBatch.has(base)) return base;
  let seq = 2;
  while (usedInBatch.has(`${base}-${seq}`)) {
    seq += 1;
  }
  return `${base}-${seq}`;
}

export function evaluateImportRows(input: {
  table: ParsedSheetTable;
  mapping: ColumnMapping;
  mode: ExcelImportMode;
  existingSkus: SKU[];
  defaults: ImportDefaultsConfig;
}): EvaluatedImportRow[] {
  const { table, mapping, mode, existingSkus, defaults } = input;
  const existingByCode = new Map<string, SKU>();
  for (const s of existingSkus) {
    existingByCode.set(s.skuCode.trim().toUpperCase(), s);
  }

  const defaultExpires = new Date(Date.now() + Math.max(1, defaults.defaultExpirationDays) * 86400000)
    .toISOString()
    .slice(0, 10);

  const seenBatchCodes = new Set<string>();
  const readCell = (row: SpreadsheetCell[], field: SKUImportField): SpreadsheetCell => {
    const idx = mapping[field];
    if (idx === null || idx < 0) return null;
    return row[idx] ?? null;
  };

  return table.rows.map((row, idx) => {
    const rowNumber = idx + 2;
    const errors: string[] = [];

    const brand = sanitizeCellText(readCell(row, 'brand'));
    const name = sanitizeCellText(readCell(row, 'name'));
    const rawFlavor = sanitizeCellText(readCell(row, 'flavor'));
    const flavor = rawFlavor || defaults.defaultFlavor.trim() || 'Original';
    const rawCategory = sanitizeCellText(readCell(row, 'category'));
    const category = rawCategory || defaults.defaultCategory.trim() || 'Snack saludable';

    const rawWeight = readCell(row, 'weightGrams');
    const parsedWeight = parseSpreadsheetNumber(rawWeight);
    const weightGrams =
      rawWeight === null || rawWeight === ''
        ? defaults.defaultWeightGrams
        : parsedWeight !== null
          ? Math.round(parsedWeight)
          : 0;

    if (!brand) errors.push('Falta Marca');
    if (!name) errors.push('Falta Producto');
    if (!Number.isFinite(weightGrams) || weightGrams < 1) {
      errors.push('Gramaje debe ser mayor a 0');
    }

    const rawCode = sanitizeCellText(readCell(row, 'skuCode'))
      .toUpperCase()
      .replace(/\s+/g, '-');
    let skuCode = rawCode;
    if (!skuCode) {
      if (defaults.autoGenerateSkuCode && brand && name) {
        skuCode = generateSkuCodeFromText(
          brand,
          name,
          flavor,
          Math.max(1, weightGrams || defaults.defaultWeightGrams),
          seenBatchCodes
        );
      } else {
        errors.push('Falta Código SKU');
      }
    }

    if (skuCode) {
      if (seenBatchCodes.has(skuCode)) {
        errors.push(`Código duplicado en el archivo (${skuCode})`);
      }
      seenBatchCodes.add(skuCode);
    }

    const rawStock = readCell(row, 'stockFisico');
    const parsedStock = parseSpreadsheetNumber(rawStock);
    const importedStock =
      rawStock === null || rawStock === ''
        ? 0
        : parsedStock !== null
          ? Math.round(parsedStock)
          : -1;
    if (!Number.isFinite(importedStock) || importedStock < 0) {
      errors.push('Stock debe ser entero ≥ 0');
    }

    const rawMin = readCell(row, 'minStock');
    const parsedMin = parseSpreadsheetNumber(rawMin);
    const minStock =
      rawMin === null || rawMin === ''
        ? defaults.defaultMinStock
        : parsedMin !== null
          ? Math.round(parsedMin)
          : -1;
    if (!Number.isFinite(minStock) || minStock < 0) {
      errors.push('Stock mínimo inválido');
    }

    const rawCost = readCell(row, 'unitCostCLP');
    const parsedCost = parseSpreadsheetNumber(rawCost);
    const unitCostCLP =
      rawCost === null || rawCost === ''
        ? 0
        : parsedCost !== null
          ? Math.round(parsedCost)
          : -1;
    if (!Number.isFinite(unitCostCLP) || unitCostCLP < 0) {
      errors.push('Costo CLP inválido');
    }

    const rawPrice = readCell(row, 'salePriceCLP');
    const parsedPrice = parseSpreadsheetNumber(rawPrice);
    const salePriceCLP = parsedPrice !== null ? Math.round(parsedPrice) : 0;
    if (!Number.isFinite(salePriceCLP) || salePriceCLP < 100) {
      errors.push('Precio venta debe ser ≥ $100');
    }

    const rawExpires = readCell(row, 'expiresAt');
    const parsedExpires =
      rawExpires === null || rawExpires === ''
        ? defaultExpires
        : parseSpreadsheetDate(rawExpires);
    if (!parsedExpires) {
      errors.push(`Vencimiento inválido ("${String(rawExpires)}")`);
    }

    const existingSku = skuCode ? existingByCode.get(skuCode) || null : null;
    let action: EvaluatedImportRow['action'] = existingSku ? 'update' : 'create';
    let resultingStock = Math.max(0, importedStock);

    if (existingSku) {
      if (mode === 'create_only') {
        action = 'skip';
        resultingStock = existingSku.stockFisico;
      } else {
        resultingStock =
          mode === 'upsert_add'
            ? existingSku.stockFisico + Math.max(0, importedStock)
            : Math.max(0, importedStock);
        const locked = existingSku.stockReservadoOnline + existingSku.stockEnFeria;
        if (resultingStock < locked) {
          errors.push(`Stock (${resultingStock}) menor al bloqueado online + feria (${locked})`);
        }
      }
    }

    if (errors.length > 0) {
      action = 'error';
    }

    return {
      rowNumber,
      action,
      errors,
      existingSku,
      skuCode,
      brand,
      name,
      flavor,
      weightGrams: Math.max(1, weightGrams || defaults.defaultWeightGrams),
      category,
      importedStock: Math.max(0, importedStock),
      resultingStock,
      minStock: Math.max(0, minStock),
      unitCostCLP: Math.max(0, unitCostCLP),
      salePriceCLP,
      expiresAt: parsedExpires || defaultExpires,
    };
  });
}

export async function downloadInventoryExcelTemplate(settings: SystemSettings): Promise<void> {
  const sampleDate1 = new Date(Date.now() + 140 * 86400000).toISOString().slice(0, 10);
  const sampleDate2 = new Date(Date.now() + 180 * 86400000).toISOString().slice(0, 10);

  const templateRows = [
    [
      { value: 'Codigo SKU', fontWeight: 'bold' as const },
      { value: 'Marca', fontWeight: 'bold' as const },
      { value: 'Producto', fontWeight: 'bold' as const },
      { value: 'Sabor', fontWeight: 'bold' as const },
      { value: 'Gramaje (g)', fontWeight: 'bold' as const },
      { value: 'Categoria', fontWeight: 'bold' as const },
      { value: 'Stock Fisico', fontWeight: 'bold' as const },
      { value: 'Stock Minimo', fontWeight: 'bold' as const },
      { value: 'Costo Unitario CLP', fontWeight: 'bold' as const },
      { value: 'Precio Venta CLP', fontWeight: 'bold' as const },
      { value: 'Vencimiento', fontWeight: 'bold' as const },
    ],
    [
      'MIZ-BAR-NAR-35',
      'Mizo',
      'Barra Proteica',
      'Choco Naranja',
      35,
      'Colación dulce',
      48,
      settings.globalMinStockThreshold || 25,
      780,
      1490,
      sampleDate1,
    ],
    [
      'TIK-CHP-SAL-90',
      'Tika',
      'Chips Nativos',
      'Sal de Mar',
      90,
      'Snack salado',
      36,
      15,
      950,
      1990,
      sampleDate2,
    ],
  ];

  const guideRows = [
    [
      { value: 'Columna', fontWeight: 'bold' as const },
      { value: 'Obligatoria', fontWeight: 'bold' as const },
      { value: 'Formato y ejemplo', fontWeight: 'bold' as const },
    ],
    ['Codigo SKU', 'Opcional*', 'Texto único (ej. MIZ-BAR-NAR-35). Si la dejas vacía, el sistema puede autogenerarlo.'],
    ['Marca', 'Sí', 'Nombre de la marca (ej. Mizo, Tika, Underfive, Nutriza).'],
    ['Producto', 'Sí', 'Nombre base del producto (ej. Barra Proteica, Alfajor Proteico).'],
    ['Sabor', 'No', 'Sabor o variedad (si va vacío se usa "Original").'],
    ['Gramaje (g)', 'No', 'Número entero en gramos (ej. 35, 90).'],
    ['Categoria', 'No', 'Ej. Colación dulce, Snack salado, Alfajores.'],
    ['Stock Fisico', 'No', 'Unidades enteras ≥ 0. En modo "Sumar stock", se añade al existente.'],
    ['Stock Minimo', 'No', 'Umbral de alerta de reposición.'],
    ['Costo Unitario CLP', 'No', 'Costo unitario en pesos chilenos (sin decimales).'],
    ['Precio Venta CLP', 'Sí', 'Precio de venta en CLP ≥ 100.'],
    ['Vencimiento', 'No', 'Formato YYYY-MM-DD o DD/MM/YYYY (ej. 2027-05-30 o 30/05/2027).'],
  ];

  const { default: writeExcelFile } = await import('write-excel-file/browser');
  await writeExcelFile(
    [
      {
        sheet: 'Inventario',
        data: templateRows,
        columns: [
          { width: 18 },
          { width: 14 },
          { width: 22 },
          { width: 18 },
          { width: 13 },
          { width: 18 },
          { width: 14 },
          { width: 14 },
          { width: 19 },
          { width: 18 },
          { width: 15 },
        ],
      },
      {
        sheet: 'Instrucciones',
        data: guideRows,
        columns: [{ width: 22 }, { width: 14 }, { width: 76 }],
      },
    ]
  ).toFile(`plantilla-inventario-melivilu.xlsx`);
}

export async function exportInventoryToExcel(
  skus: SKU[],
  effectiveMin: (s: SKU) => number
): Promise<void> {
  const header = [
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
  ].map((title) => ({ value: title, fontWeight: 'bold' as const }));

  const dataRows = skus.map((s) => [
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

  const { default: writeExcelFile } = await import('write-excel-file/browser');
  await writeExcelFile([header, ...dataRows], {
    sheet: 'Inventario',
    columns: [
      { width: 18 },
      { width: 14 },
      { width: 22 },
      { width: 18 },
      { width: 12 },
      { width: 18 },
      { width: 13 },
      { width: 16 },
      { width: 11 },
      { width: 12 },
      { width: 13 },
      { width: 18 },
      { width: 17 },
      { width: 18 },
      { width: 14 },
    ],
  }).toFile(`inventario-melivilu-${new Date().toISOString().slice(0, 10)}.xlsx`);
}
