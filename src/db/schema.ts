import { relations } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export interface OrderItemSelectionJSON {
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

export interface OrderItemJSON {
  id: string;
  itemType: 'sku' | 'pack';
  skuId?: string;
  packId?: string;
  itemName: string;
  quantity: number;
  unitPriceCLP: number;
  autoFill?: boolean;
  selections?: OrderItemSelectionJSON[];
}

export interface OrderSkuAllocationJSON {
  skuId: string;
  qty: number;
  unitCostCLP: number;
}

export interface FeriaItemJSON {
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

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  fullName: text('full_name').notNull(),
  role: text('role').notNull().default('operador'),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const authorizedEmails = pgTable('authorized_emails', {
  id: serial('id').primaryKey(),
  email: text('email').notNull().unique(),
  fullName: text('full_name').notNull().default(''),
  role: text('role').notNull().default('operador'),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const systemSettings = pgTable('system_settings', {
  id: integer('id').primaryKey().default(1),
  reserveExpirationMinutes: integer('reserve_expiration_minutes').notNull().default(30),
  globalMinStockThreshold: integer('global_min_stock_threshold').notNull().default(25),
  expirationAlertDays: integer('expiration_alert_days').notNull().default(30),
  targetMarginPct: doublePrecision('target_margin_pct').notNull().default(42),
  defaultShippingCostCLP: integer('default_shipping_cost_clp').notNull().default(4990),
  sessionDurationHours: integer('session_duration_hours').notNull().default(12),
  seeded: boolean('seeded').notNull().default(false),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const skus = pgTable('skus', {
  id: text('id').primaryKey(),
  skuCode: text('sku_code').notNull(),
  brand: text('brand').notNull(),
  name: text('name').notNull(),
  flavor: text('flavor').notNull(),
  weightGrams: integer('weight_grams').notNull(),
  category: text('category').notNull(),
  stockFisico: integer('stock_fisico').notNull().default(0),
  stockReservadoOnline: integer('stock_reservado_online').notNull().default(0),
  stockEnFeria: integer('stock_en_feria').notNull().default(0),
  minStock: integer('min_stock').notNull().default(0),
  unitCostCLP: integer('unit_cost_clp').notNull().default(0),
  salePriceCLP: integer('sale_price_clp').notNull().default(1000),
  expiresAt: text('expires_at').notNull(),
  active: boolean('active').notNull().default(true),
  updatedAt: text('updated_at').notNull(),
});

export const packs = pgTable('packs', {
  id: text('id').primaryKey(),
  packCode: text('pack_code').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  salePriceCLP: integer('sale_price_clp').notNull(),
  active: boolean('active').notNull().default(true),
  createdAt: text('created_at').notNull(),
});

export const packRules = pgTable('pack_rules', {
  id: text('id').primaryKey(),
  packId: text('pack_id')
    .notNull()
    .references(() => packs.id, { onDelete: 'cascade' }),
  ruleType: text('rule_type').notNull(),
  skuId: text('sku_id'),
  label: text('label').notNull().default(''),
  matchValue: text('match_value').notNull(),
  matchValues: jsonb('match_values').$type<string[]>().notNull().default([]),
  allowedSkuIds: jsonb('allowed_sku_ids').$type<string[]>().notNull().default([]),
  requiredQty: integer('required_qty').notNull(),
});

export const packsRelations = relations(packs, ({ many }) => ({
  rules: many(packRules),
}));

export const packRulesRelations = relations(packRules, ({ one }) => ({
  pack: one(packs, {
    fields: [packRules.packId],
    references: [packs.id],
  }),
}));

export const orders = pgTable('orders', {
  id: text('id').primaryKey(),
  orderNumber: text('order_number').notNull(),
  channel: text('channel').notNull(),
  customerName: text('customer_name').notNull(),
  customerPhone: text('customer_phone').notNull(),
  shippingRegion: text('shipping_region').notNull(),
  shippingAddress: text('shipping_address').notNull().default(''),
  shippingCostCLP: integer('shipping_cost_clp').notNull().default(0),
  discountCLP: integer('discount_clp').notNull().default(0),
  status: text('status').notNull(),
  totalCLP: integer('total_clp').notNull(),
  paymentProofRef: text('payment_proof_ref').notNull().default(''),
  notes: text('notes').notNull().default(''),
  pickedLines: jsonb('picked_lines').$type<Record<string, boolean>>().notNull().default({}),
  items: jsonb('items').$type<OrderItemJSON[]>().notNull(),
  skuAllocations: jsonb('sku_allocations').$type<OrderSkuAllocationJSON[]>().notNull(),
  reservedUntil: text('reserved_until'),
  paidAt: text('paid_at'),
  dispatchedAt: text('dispatched_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const feriaSessions = pgTable('feria_sessions', {
  id: text('id').primaryKey(),
  location: text('location').notNull(),
  sessionDate: text('session_date').notNull(),
  status: text('status').notNull(),
  openedBy: text('opened_by').notNull(),
  closedBy: text('closed_by'),
  estimatedRevenueCLP: integer('estimated_revenue_clp').notNull().default(0),
  notes: text('notes').notNull().default(''),
  openedAt: text('opened_at').notNull(),
  closedAt: text('closed_at'),
  items: jsonb('items').$type<FeriaItemJSON[]>().notNull(),
});

export const stockMovements = pgTable('stock_movements', {
  id: text('id').primaryKey(),
  skuId: text('sku_id').notNull(),
  skuName: text('sku_name').notNull(),
  movementType: text('movement_type').notNull(),
  deltaFisico: integer('delta_fisico').notNull().default(0),
  deltaOnline: integer('delta_online').notNull().default(0),
  deltaFeria: integer('delta_feria').notNull().default(0),
  referenceId: text('reference_id'),
  actorEmail: text('actor_email').notNull().default(''),
  note: text('note').notNull().default(''),
  createdAt: text('created_at').notNull(),
});

export const criticalErrorLogs = pgTable('critical_error_logs', {
  id: text('id').primaryKey(),
  category: text('category').notNull(),
  severity: text('severity').notNull().default('error'),
  source: text('source').notNull().default(''),
  message: text('message').notNull(),
  stackTrace: text('stack_trace').notNull().default(''),
  errorCode: text('error_code').notNull().default(''),
  endpoint: text('endpoint').notNull().default(''),
  httpStatus: integer('http_status'),
  deviceType: text('device_type').notNull().default(''),
  userAgent: text('user_agent').notNull().default(''),
  affectedUser: text('affected_user').notNull().default(''),
  pageUrl: text('page_url').notNull().default(''),
  metadata: jsonb('metadata')
    .$type<Record<string, string | number | boolean | null>>()
    .notNull()
    .default({}),
  createdAt: text('created_at').notNull(),
});

export const botApiTokens = pgTable('bot_api_tokens', {
  id: integer('id').primaryKey().default(1),
  label: text('label').notNull().default('Bot WhatsApp (Hermes)'),
  tokenHash: text('token_hash').notNull(),
  tokenPrefix: text('token_prefix').notNull(),
  createdBy: text('created_by').notNull().default(''),
  updatedAt: text('updated_at').notNull(),
});

export const posSales = pgTable('pos_sales', {
  id: text('id').primaryKey(),
  saleNumber: text('sale_number').notNull(),
  documentType: text('document_type').notNull().default('boleta'),
  paymentMethod: text('payment_method').notNull().default('efectivo'),
  customerName: text('customer_name').notNull().default('Cliente Presencial'),
  subtotalCLP: integer('subtotal_clp').notNull(),
  discountCLP: integer('discount_clp').notNull().default(0),
  totalCLP: integer('total_clp').notNull(),
  amountPaidCLP: integer('amount_paid_clp').notNull(),
  changeCLP: integer('change_clp').notNull().default(0),
  notes: text('notes').notNull().default(''),
  status: text('status').notNull().default('completada'),
  cashierEmail: text('cashier_email').notNull().default(''),
  items: jsonb('items').$type<OrderItemJSON[]>().notNull(),
  skuAllocations: jsonb('sku_allocations').$type<OrderSkuAllocationJSON[]>().notNull(),
  createdAt: text('created_at').notNull(),
});

