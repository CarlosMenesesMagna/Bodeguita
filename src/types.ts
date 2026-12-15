export type OrderStatus = 'pendiente_pago' | 'pagado' | 'despachado' | 'cancelado';
export type OrderChannel = 'whatsapp_bot' | 'tiktok_live' | 'instagram' | 'manual';

export interface AuthUser {
  id?: number;
  uid: string;
  email: string;
  fullName: string;
  role: 'admin' | 'operador';
}

export interface TeamMember {
  id: number;
  email: string;
  fullName: string;
  role: 'admin' | 'operador';
  active: boolean;
  hasSignedIn: boolean;
  createdAt: string;
}

export interface SystemSettings {
  reserveExpirationMinutes: number;
  globalMinStockThreshold: number;
  expirationAlertDays: number;
  targetMarginPct: number;
  defaultShippingCostCLP: number;
  sessionDurationHours: number;
}

export interface SKU {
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
  stockDisponible: number;
  minStock: number;
  unitCostCLP: number;
  salePriceCLP: number;
  expiresAt: string;
  active: boolean;
  updatedAt: string;
}

export type PackRuleType = 'sku' | 'brand' | 'category' | 'custom';

export interface PackRule {
  id: string;
  ruleType: PackRuleType;
  skuId?: string;
  label?: string;
  matchValue: string;
  matchValues?: string[];
  allowedSkuIds?: string[];
  requiredQty: number;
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

export interface Pack {
  id: string;
  packCode: string;
  name: string;
  description: string;
  salePriceCLP: number;
  active: boolean;
  packsDisponibles: number;
  rules: Array<{
    id: string;
    ruleType: PackRuleType;
    skuId?: string;
    label?: string;
    matchValue: string;
    matchValues?: string[];
    allowedSkuIds?: string[];
    requiredQty: number;
  }>;
  resolvedRules: PackRule[];
  createdAt: string;
}

export interface OrderItemSelection {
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

export interface OrderItem {
  id: string;
  itemType: 'sku' | 'pack';
  skuId?: string;
  packId?: string;
  itemName: string;
  quantity: number;
  unitPriceCLP: number;
  autoFill?: boolean;
  selections?: OrderItemSelection[];
}

export interface Order {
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
  pickedLines?: Record<string, boolean>;
  reservedUntil?: string;
  paidAt?: string;
  dispatchedAt?: string;
  createdAt: string;
  updatedAt: string;
  items: OrderItem[];
  skuAllocations: Array<{ skuId: string; qty: number; unitCostCLP?: number }>;
}

export interface FeriaItem {
  skuId: string;
  skuCode: string;
  brand: string;
  name: string;
  flavor: string;
  weightGrams?: number;
  loadedQty: number;
  leftoverQty: number | null;
  soldQty: number | null;
  unitCostCLP?: number;
  unitPriceCLP: number;
}

export interface FeriaSession {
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
  items: FeriaItem[];
}

export type POSPaymentMethod = 'efectivo' | 'tarjeta' | 'transferencia' | 'webpay';
export type POSDocumentType = 'boleta' | 'comprobante_interno';
export type POSSaleStatus = 'completada' | 'anulada';

export interface POSSale {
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
  items: OrderItem[];
  skuAllocations: Array<{ skuId: string; qty: number; unitCostCLP?: number }>;
  createdAt: string;
}

export interface StockMovement {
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

export interface DailySalesPoint {
  date: string;
  label: string;
  onlineCLP: number;
  feriaCLP: number;
  posCLP?: number;
  totalCLP: number;
  operationsCount: number;
}

export interface DashboardMetrics {
  capitalCostCLP: number;
  potentialRetailCLP: number;
  projectedGrossProfitCLP: number;
  projectedMarginPct: number;
  byBrand: Array<{
    brand: string;
    totalUnits: number;
    costCapitalCLP: number;
    retailValueCLP: number;
    shareOfCapitalPct: number;
  }>;
  bySKU: Array<{
    id: string;
    skuCode: string;
    brand: string;
    name: string;
    flavor: string;
    weightGrams: number;
    stockFisico: number;
    stockDisponible: number;
    unitCostCLP: number;
    salePriceCLP: number;
    capitalCostCLP: number;
    retailValueCLP: number;
    marginPct: number;
  }>;
  onlineChannel: {
    revenueCLP: number;
    cogsCLP: number;
    netMarginCLP: number;
    marginPct: number;
    count: number;
  };
  feriaChannel: {
    revenueCLP: number;
    cogsCLP: number;
    netMarginCLP: number;
    marginPct: number;
    count: number;
  };
  posChannel?: {
    revenueCLP: number;
    cogsCLP: number;
    netMarginCLP: number;
    marginPct: number;
    count: number;
  };
  salesHistory7d?: DailySalesPoint[];
  monthlySalesTotalCLP: number;
  monthlyOrdersCount: number;
  monthlyFeriaCount: number;
  monthlyPosCount?: number;
  currentAverageMarginPct: number;
  currentMarginSource: 'real' | 'proyectado';
  activeOrdersCount: number;
  pendingPaymentOrdersCount: number;
  readyToDispatchOrdersCount: number;
  topSelling: Array<{
    skuId: string;
    label: string;
    onlineUnits: number;
    feriaUnits: number;
    totalUnits: number;
    revenueCLP: number;
  }>;
  lowRotationSKUs: Array<{
    id: string;
    label: string;
    stockFisico: number;
    capitalCostCLP: number;
  }>;
  criticalStockAlerts: Array<{
    id: string;
    skuCode: string;
    label: string;
    stockDisponible: number;
    threshold: number;
    restockCost12CLP: number;
  }>;
  expiringAlerts: Array<{
    id: string;
    skuCode: string;
    label: string;
    expiresAt: string;
    daysLeft: number;
    stockFisico: number;
    capitalAtRiskCLP: number;
  }>;
}

export type CriticalErrorCategory = 'auth' | 'network' | 'runtime';
export type CriticalErrorSeverity = 'error' | 'warning';

export interface CriticalErrorLog {
  id: string;
  category: CriticalErrorCategory;
  severity: CriticalErrorSeverity;
  source: string;
  message: string;
  stackTrace: string;
  errorCode: string;
  endpoint: string;
  httpStatus: number | null;
  deviceType: string;
  userAgent: string;
  affectedUser: string;
  pageUrl: string;
  metadata: Record<string, string | number | boolean | null>;
  createdAt: string;
}

