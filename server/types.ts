export type OrderStatus = 'pendiente_pago' | 'pagado' | 'despachado' | 'cancelado';
export type OrderChannel = 'whatsapp_bot' | 'tiktok_live' | 'instagram' | 'manual';

export interface SystemSettings {
  reserveExpirationMinutes: number;
  globalMinStockThreshold: number;
  expirationAlertDays: number;
  targetMarginPct: number;
  defaultShippingCostCLP: number;
  sessionDurationHours: number;
}

export interface SKURecord {
  id: string;
  skuCode: string;
  brand: string;
  name: string;
  flavor: string;
  weightGrams: number;
  category: string;
  stockFisico: number;
  stockReservadoOnline: number;
  stockEnFeria: number;
  minStock: number;
  unitCostCLP: number;
  salePriceCLP: number;
  expiresAt: string;
  active: boolean;
  updatedAt: string;
}

export interface SKUView extends SKURecord {
  stockDisponible: number;
}

export type PackRuleType = 'sku' | 'brand' | 'category' | 'custom';

export interface PackRuleRecord {
  id: string;
  ruleType: PackRuleType;
  skuId?: string;
  label?: string;
  matchValue: string;
  matchValues?: string[];
  allowedSkuIds?: string[];
  requiredQty: number;
}

export interface PackRecord {
  id: string;
  packCode: string;
  name: string;
  description: string;
  salePriceCLP: number;
  active: boolean;
  rules: PackRuleRecord[];
  createdAt: string;
}

export interface PackView extends PackRecord {
  packsDisponibles: number;
  resolvedRules: Array<
    PackRuleRecord & {
      totalAvailablePool: number;
      matchingSkus: Array<{
        skuId: string;
        skuCode: string;
        brand: string;
        name: string;
        flavor: string;
        weightGrams: number;
        category: string;
        unitCostCLP: number;
        expiresAt: string;
        stockDisponible: number;
      }>;
    }
  >;
}

export interface OrderItemSelectionRecord {
  id: string;
  ruleId?: string;
  skuId: string;
  skuCode: string;
  brand: string;
  name: string;
  flavor: string;
  weightGrams: number;
  quantity: number;
  expiresAt: string;
}

export interface OrderItemRecord {
  id: string;
  itemType: 'sku' | 'pack';
  skuId?: string;
  packId?: string;
  itemName: string;
  quantity: number;
  unitPriceCLP: number;
  autoFill?: boolean;
  selections?: OrderItemSelectionRecord[];
}

export interface OrderRecord {
  id: string;
  orderNumber: string;
  channel: OrderChannel;
  customerName: string;
  customerPhone: string;
  shippingRegion: string;
  shippingAddress: string;
  shippingCostCLP: number;
  discountCLP: number;
  status: OrderStatus;
  totalCLP: number;
  paymentProofRef: string;
  notes: string;
  pickedLines: Record<string, boolean>;
  reservedUntil?: string;
  paidAt?: string;
  dispatchedAt?: string;
  createdAt: string;
  updatedAt: string;
  items: OrderItemRecord[];
  skuAllocations: Array<{ skuId: string; qty: number; unitCostCLP: number }>;
}

export interface FeriaItemRecord {
  skuId: string;
  skuCode: string;
  brand: string;
  name: string;
  flavor: string;
  weightGrams: number;
  loadedQty: number;
  leftoverQty: number | null;
  soldQty: number | null;
  unitCostCLP: number;
  unitPriceCLP: number;
}

export interface FeriaSessionRecord {
  id: string;
  location: string;
  sessionDate: string;
  status: 'abierta' | 'cerrada';
  openedBy: string;
  closedBy?: string;
  estimatedRevenueCLP: number;
  notes: string;
  openedAt: string;
  closedAt?: string;
  items: FeriaItemRecord[];
}

export type POSPaymentMethod = 'efectivo' | 'tarjeta' | 'transferencia' | 'webpay';
export type POSDocumentType = 'boleta' | 'comprobante_interno';
export type POSSaleStatus = 'completada' | 'anulada';

export interface POSSaleRecord {
  id: string;
  saleNumber: string;
  documentType: POSDocumentType;
  paymentMethod: POSPaymentMethod;
  customerName: string;
  subtotalCLP: number;
  discountCLP: number;
  totalCLP: number;
  amountPaidCLP: number;
  changeCLP: number;
  notes: string;
  status: POSSaleStatus;
  cashierEmail: string;
  items: OrderItemRecord[];
  skuAllocations: Array<{ skuId: string; qty: number; unitCostCLP: number }>;
  createdAt: string;
}

export interface StockMovementRecord {
  id: string;
  skuId: string;
  skuName: string;
  movementType:
    | 'restock'
    | 'merma'
    | 'online_reserve'
    | 'online_confirm'
    | 'online_release'
    | 'feria_load'
    | 'feria_sale'
    | 'feria_return'
    | 'pos_sale'
    | 'pos_void';
  deltaFisico: number;
  deltaOnline: number;
  deltaFeria: number;
  referenceId?: string;
  actorEmail: string;
  note: string;
  createdAt: string;
}

