-- BodegaFit: Esquema PostgreSQL (Cloud SQL / PostgreSQL 16)
-- Soporta Packs con reglas mixtas (SKU/sabor específico y Marca/Categoría a elección),
-- Surtido FEFO, Parámetros Editables (system_settings) y Métricas de Capital.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Usuarios operadores (Admin / Bodega / Feria)
CREATE TABLE IF NOT EXISTS users (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email         TEXT NOT NULL UNIQUE,
    full_name     TEXT NOT NULL,
    role          TEXT NOT NULL CHECK (role IN ('admin', 'operador')),
    password_hash TEXT NOT NULL,
    active        BOOLEAN NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Parámetros globales editables desde UI (sin tocar código)
CREATE TABLE IF NOT EXISTS system_settings (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL,
    value_type  TEXT NOT NULL CHECK (value_type IN ('int', 'float', 'string', 'bool')),
    description TEXT NOT NULL DEFAULT '',
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO system_settings (key, value, value_type, description) VALUES
    ('reserve_expiration_minutes', '30', 'int', 'Minutos antes de liberar reservas online en estado pendiente_pago'),
    ('global_min_stock_threshold', '25', 'int', 'Umbral global de stock crítico cuando un SKU no define mínimo propio'),
    ('expiration_alert_days', '30', 'int', 'Días de anticipación para alertar productos próximos a vencer y priorizar FEFO'),
    ('target_margin_pct', '42', 'float', 'Margen bruto objetivo porcentual para alertas de rentabilidad'),
    ('default_shipping_cost_clp', '4990', 'int', 'Costo de envío referencial a regiones en CLP'),
    ('session_duration_hours', '12', 'int', 'Duración de la sesión JWT en tablet y computador')
ON CONFLICT (key) DO NOTHING;

-- 3. Catálogo único de SKUs individuales (Mizo, Tika, Underfive, Nutriza, etc.)
-- Invariante crítico: stock_fisico >= stock_reservado_online + stock_en_feria
CREATE TABLE IF NOT EXISTS skus (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sku_code               TEXT NOT NULL UNIQUE,
    brand                  TEXT NOT NULL,
    name                   TEXT NOT NULL,
    flavor                 TEXT NOT NULL,
    weight_grams           INTEGER NOT NULL CHECK (weight_grams > 0),
    category               TEXT NOT NULL DEFAULT 'Snack saludable',
    stock_fisico           INTEGER NOT NULL DEFAULT 0 CHECK (stock_fisico >= 0),
    stock_reservado_online INTEGER NOT NULL DEFAULT 0 CHECK (stock_reservado_online >= 0),
    stock_en_feria         INTEGER NOT NULL DEFAULT 0 CHECK (stock_en_feria >= 0),
    min_stock              INTEGER NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
    unit_cost_clp          INTEGER NOT NULL CHECK (unit_cost_clp >= 0),
    sale_price_clp         INTEGER NOT NULL CHECK (sale_price_clp > 0),
    expires_at             DATE,
    active                 BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_stock_allocation CHECK (
        stock_fisico >= (stock_reservado_online + stock_en_feria)
    )
);

CREATE INDEX IF NOT EXISTS idx_skus_brand_active ON skus (brand, active);
CREATE INDEX IF NOT EXISTS idx_skus_category_active ON skus (category, active);
CREATE INDEX IF NOT EXISTS idx_skus_fefo ON skus (expires_at ASC NULLS LAST) WHERE active = TRUE;

-- 4. Packs y Reglas Unificadas (SKU/sabor específico OR Marca/Categoría elegible)
CREATE TABLE IF NOT EXISTS packs (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pack_code      TEXT NOT NULL UNIQUE,
    name           TEXT NOT NULL,
    description    TEXT NOT NULL DEFAULT '',
    sale_price_clp INTEGER NOT NULL CHECK (sale_price_clp > 0),
    active         BOOLEAN NOT NULL DEFAULT TRUE,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pack_rules (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pack_id      UUID NOT NULL REFERENCES packs(id) ON DELETE CASCADE,
    rule_type    TEXT NOT NULL CHECK (rule_type IN ('sku', 'brand', 'category')),
    sku_id       UUID REFERENCES skus(id) ON DELETE RESTRICT,
    match_value  TEXT NOT NULL DEFAULT '',
    required_qty INTEGER NOT NULL CHECK (required_qty > 0),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_pack_rule_target CHECK (
        (rule_type = 'sku' AND sku_id IS NOT NULL) OR
        (rule_type IN ('brand', 'category') AND sku_id IS NULL AND LENGTH(TRIM(match_value)) > 0)
    )
);

CREATE INDEX IF NOT EXISTS idx_pack_rules_pack ON pack_rules (pack_id);
CREATE INDEX IF NOT EXISTS idx_pack_rules_sku ON pack_rules (sku_id) WHERE sku_id IS NOT NULL;

-- 5. Pedidos Online (Bot WhatsApp, TikTok Live, Instagram)
CREATE TABLE IF NOT EXISTS orders (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_number      TEXT NOT NULL UNIQUE,
    channel           TEXT NOT NULL CHECK (channel IN ('whatsapp_bot', 'tiktok_live', 'instagram', 'manual')),
    customer_name     TEXT NOT NULL,
    customer_phone    TEXT NOT NULL,
    shipping_region   TEXT NOT NULL,
    shipping_address  TEXT NOT NULL DEFAULT '',
    status            TEXT NOT NULL CHECK (status IN ('pendiente_pago', 'pagado', 'despachado', 'cancelado')),
    total_clp         INTEGER NOT NULL CHECK (total_clp >= 0),
    payment_proof_ref TEXT NOT NULL DEFAULT '',
    notes             TEXT NOT NULL DEFAULT '',
    reserved_until    TIMESTAMPTZ,
    paid_at           TIMESTAMPTZ,
    dispatched_at     TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_orders_status_created ON orders (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_reserved_until ON orders (reserved_until) WHERE status = 'pendiente_pago';

CREATE TABLE IF NOT EXISTS order_items (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id       UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    item_type      TEXT NOT NULL CHECK (item_type IN ('sku', 'pack')),
    sku_id         UUID REFERENCES skus(id) ON DELETE RESTRICT,
    pack_id        UUID REFERENCES packs(id) ON DELETE RESTRICT,
    item_name      TEXT NOT NULL,
    quantity       INTEGER NOT NULL CHECK (quantity > 0),
    unit_price_clp INTEGER NOT NULL CHECK (unit_price_clp >= 0),
    auto_fill      BOOLEAN NOT NULL DEFAULT FALSE
);

-- Sabores y gramajes exactos asignados a cada línea del pedido (Hoja de Armado)
CREATE TABLE IF NOT EXISTS order_item_selections (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_item_id UUID NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
    rule_id       UUID REFERENCES pack_rules(id) ON DELETE SET NULL,
    sku_id        UUID NOT NULL REFERENCES skus(id) ON DELETE RESTRICT,
    quantity      INTEGER NOT NULL CHECK (quantity > 0)
);

CREATE INDEX IF NOT EXISTS idx_order_item_selections_item ON order_item_selections (order_item_id);

-- Snapshot agregado de SKU + costo unitario al momento del pedido (para cálculo exacto de COGS y márgenes)
CREATE TABLE IF NOT EXISTS order_sku_allocations (
    order_id      UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    sku_id        UUID NOT NULL REFERENCES skus(id) ON DELETE RESTRICT,
    qty           INTEGER NOT NULL CHECK (qty > 0),
    unit_cost_clp INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (order_id, sku_id)
);

-- 6. Jornadas de Feria Libre (Ej. Domingos en Colina) - Flujo de Conteo Inverso
CREATE TABLE IF NOT EXISTS feria_sessions (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    location              TEXT NOT NULL DEFAULT 'Feria Libre Colina',
    session_date          DATE NOT NULL DEFAULT CURRENT_DATE,
    status                TEXT NOT NULL CHECK (status IN ('abierta', 'cerrada')),
    opened_by             UUID REFERENCES users(id),
    closed_by             UUID REFERENCES users(id),
    estimated_revenue_clp INTEGER NOT NULL DEFAULT 0,
    notes                 TEXT NOT NULL DEFAULT '',
    opened_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    closed_at             TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_feria_open_session ON feria_sessions (location) WHERE status = 'abierta';

CREATE TABLE IF NOT EXISTS feria_items (
    session_id     UUID NOT NULL REFERENCES feria_sessions(id) ON DELETE CASCADE,
    sku_id         UUID NOT NULL REFERENCES skus(id) ON DELETE RESTRICT,
    loaded_qty     INTEGER NOT NULL CHECK (loaded_qty > 0),
    leftover_qty   INTEGER CHECK (leftover_qty >= 0),
    sold_qty       INTEGER GENERATED ALWAYS AS (
                       CASE WHEN leftover_qty IS NULL THEN NULL ELSE loaded_qty - leftover_qty END
                   ) STORED,
    unit_cost_clp  INTEGER NOT NULL DEFAULT 0,
    unit_price_clp INTEGER NOT NULL CHECK (unit_price_clp > 0),
    PRIMARY KEY (session_id, sku_id),
    CONSTRAINT chk_leftover_le_loaded CHECK (leftover_qty IS NULL OR leftover_qty <= loaded_qty)
);

-- 7. Libro mayor auditable de movimientos de stock
CREATE TABLE IF NOT EXISTS stock_movements (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sku_id         UUID NOT NULL REFERENCES skus(id) ON DELETE RESTRICT,
    movement_type  TEXT NOT NULL CHECK (movement_type IN (
        'restock', 'merma', 'online_reserve', 'online_confirm', 'online_release',
        'feria_load', 'feria_sale', 'feria_return'
    )),
    delta_fisico   INTEGER NOT NULL DEFAULT 0,
    delta_online   INTEGER NOT NULL DEFAULT 0,
    delta_feria    INTEGER NOT NULL DEFAULT 0,
    reference_id   UUID,
    note           TEXT NOT NULL DEFAULT '',
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stock_movements_sku_created ON stock_movements (sku_id, created_at DESC);
