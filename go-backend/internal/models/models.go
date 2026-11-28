package models

import (
	"time"

	"github.com/google/uuid"
)

type User struct {
	ID           uuid.UUID `json:"id"`
	Email        string    `json:"email"`
	FullName     string    `json:"full_name"`
	Role         string    `json:"role"`
	PasswordHash string    `json:"-"`
	Active       bool      `json:"active"`
	CreatedAt    time.Time `json:"created_at"`
}

type SystemSettings struct {
	ReserveExpirationMinutes int     `json:"reserve_expiration_minutes"`
	GlobalMinStockThreshold  int     `json:"global_min_stock_threshold"`
	ExpirationAlertDays      int     `json:"expiration_alert_days"`
	TargetMarginPct          float64 `json:"target_margin_pct"`
	DefaultShippingCostCLP   int     `json:"default_shipping_cost_clp"`
	SessionDurationHours     int     `json:"session_duration_hours"`
}

type SKU struct {
	ID                   uuid.UUID  `json:"id"`
	SKUCode              string     `json:"sku_code"`
	Brand                string     `json:"brand"`
	Name                 string     `json:"name"`
	Flavor               string     `json:"flavor"`
	WeightGrams          int        `json:"weight_grams"`
	Category             string     `json:"category"`
	StockFisico          int        `json:"stock_fisico"`
	StockReservadoOnline int        `json:"stock_reservado_online"`
	StockEnFeria         int        `json:"stock_en_feria"`
	StockDisponible      int        `json:"stock_disponible"`
	MinStock             int        `json:"min_stock"`
	UnitCostCLP          int        `json:"unit_cost_clp"`
	SalePriceCLP         int        `json:"sale_price_clp"`
	ExpiresAt            *time.Time `json:"expires_at,omitempty"`
	Active               bool       `json:"active"`
	UpdatedAt            time.Time  `json:"updated_at"`
}

type PackRule struct {
	ID          uuid.UUID  `json:"id"`
	PackID      uuid.UUID  `json:"pack_id"`
	RuleType    string     `json:"rule_type"` // "sku" | "brand" | "category"
	SKUID       *uuid.UUID `json:"sku_id,omitempty"`
	MatchValue  string     `json:"match_value"`
	RequiredQty int        `json:"required_qty"`
}

type Pack struct {
	ID              uuid.UUID  `json:"id"`
	PackCode        string     `json:"pack_code"`
	Name            string     `json:"name"`
	Description     string     `json:"description"`
	SalePriceCLP    int        `json:"sale_price_clp"`
	Active          bool       `json:"active"`
	PacksDisponible int        `json:"packs_disponibles"`
	Rules           []PackRule `json:"rules"`
	CreatedAt       time.Time  `json:"created_at"`
}

type PackRuleInput struct {
	RuleType    string     `json:"rule_type"` // "sku" | "brand" | "category"
	SKUID       *uuid.UUID `json:"sku_id,omitempty"`
	MatchValue  string     `json:"match_value"`
	RequiredQty int        `json:"required_qty"`
}

type SavePackInput struct {
	PackCode     string          `json:"pack_code"`
	Name         string          `json:"name"`
	Description  string          `json:"description"`
	SalePriceCLP int             `json:"sale_price_clp"`
	Active       *bool           `json:"active,omitempty"`
	Rules        []PackRuleInput `json:"rules"`
}

type OrderStatus string

const (
	OrderPendingPayment OrderStatus = "pendiente_pago"
	OrderPaid           OrderStatus = "pagado"
	OrderDispatched     OrderStatus = "despachado"
	OrderCancelled      OrderStatus = "cancelado"
)

type OrderSelectionInput struct {
	RuleID   *uuid.UUID `json:"rule_id,omitempty"`
	SKUID    uuid.UUID  `json:"sku_id"`
	Quantity int        `json:"quantity"`
}

type OrderItemInput struct {
	ItemType   string                `json:"item_type"` // "sku" | "pack"
	SKUID      *uuid.UUID            `json:"sku_id,omitempty"`
	PackID     *uuid.UUID            `json:"pack_id,omitempty"`
	Quantity   int                   `json:"quantity"`
	AutoFill   bool                  `json:"auto_fill"`
	Selections []OrderSelectionInput `json:"selections,omitempty"`
}

type CreateOrderInput struct {
	Channel         string           `json:"channel"`
	CustomerName    string           `json:"customer_name"`
	CustomerPhone   string           `json:"customer_phone"`
	ShippingRegion  string           `json:"shipping_region"`
	ShippingAddress string           `json:"shipping_address"`
	Notes           string           `json:"notes"`
	ReserveMinutes  int              `json:"reserve_minutes"`
	Items           []OrderItemInput `json:"items"`
}

type OrderItemSelection struct {
	ID          uuid.UUID  `json:"id"`
	RuleID      *uuid.UUID `json:"rule_id,omitempty"`
	SKUID       uuid.UUID  `json:"sku_id"`
	SKUCode     string     `json:"sku_code,omitempty"`
	Brand       string     `json:"brand,omitempty"`
	Name        string     `json:"name,omitempty"`
	Flavor      string     `json:"flavor,omitempty"`
	WeightGrams int        `json:"weight_grams,omitempty"`
	ExpiresAt   *time.Time `json:"expires_at,omitempty"`
	Quantity    int        `json:"quantity"`
}

type OrderItem struct {
	ID           uuid.UUID            `json:"id"`
	ItemType     string               `json:"item_type"`
	SKUID        *uuid.UUID           `json:"sku_id,omitempty"`
	PackID       *uuid.UUID           `json:"pack_id,omitempty"`
	ItemName     string               `json:"item_name"`
	Quantity     int                  `json:"quantity"`
	UnitPriceCLP int                  `json:"unit_price_clp"`
	AutoFill     bool                 `json:"auto_fill"`
	Selections   []OrderItemSelection `json:"selections,omitempty"`
}

type Order struct {
	ID              uuid.UUID   `json:"id"`
	OrderNumber     string      `json:"order_number"`
	Channel         string      `json:"channel"`
	CustomerName    string      `json:"customer_name"`
	CustomerPhone   string      `json:"customer_phone"`
	ShippingRegion  string      `json:"shipping_region"`
	ShippingAddress string      `json:"shipping_address"`
	Status          OrderStatus `json:"status"`
	TotalCLP        int         `json:"total_clp"`
	PaymentProofRef string      `json:"payment_proof_ref"`
	Notes           string      `json:"notes"`
	ReservedUntil   *time.Time  `json:"reserved_until,omitempty"`
	PaidAt          *time.Time  `json:"paid_at,omitempty"`
	DispatchedAt    *time.Time  `json:"dispatched_at,omitempty"`
	CreatedAt       time.Time   `json:"created_at"`
	Items           []OrderItem `json:"items"`
}

type FeriaLoadItemInput struct {
	SKUID     uuid.UUID `json:"sku_id"`
	LoadedQty int       `json:"loaded_qty"`
}

type OpenFeriaInput struct {
	Location string               `json:"location"`
	Notes    string               `json:"notes"`
	Items    []FeriaLoadItemInput `json:"items"`
}

type FeriaLeftoverInput struct {
	SKUID       uuid.UUID `json:"sku_id"`
	LeftoverQty int       `json:"leftover_qty"`
}

type CloseFeriaInput struct {
	Notes string               `json:"notes"`
	Items []FeriaLeftoverInput `json:"items"`
}

type FeriaItem struct {
	SKUID        uuid.UUID `json:"sku_id"`
	SKUCode      string    `json:"sku_code"`
	Brand        string    `json:"brand"`
	Name         string    `json:"name"`
	Flavor       string    `json:"flavor"`
	WeightGrams  int       `json:"weight_grams"`
	LoadedQty    int       `json:"loaded_qty"`
	LeftoverQty  *int      `json:"leftover_qty,omitempty"`
	SoldQty      *int      `json:"sold_qty,omitempty"`
	UnitCostCLP  int       `json:"unit_cost_clp"`
	UnitPriceCLP int       `json:"unit_price_clp"`
}

type FeriaSession struct {
	ID                  uuid.UUID   `json:"id"`
	Location            string      `json:"location"`
	SessionDate         string      `json:"session_date"`
	Status              string      `json:"status"`
	EstimatedRevenueCLP int         `json:"estimated_revenue_clp"`
	Notes               string      `json:"notes"`
	OpenedAt            time.Time   `json:"opened_at"`
	ClosedAt            *time.Time  `json:"closed_at,omitempty"`
	Items               []FeriaItem `json:"items"`
}

type BrandCapitalBreakdown struct {
	Brand             string  `json:"brand"`
	TotalUnits        int     `json:"total_units"`
	CostCapitalCLP    int     `json:"cost_capital_clp"`
	RetailValueCLP    int     `json:"retail_value_clp"`
	ShareOfCapitalPct float64 `json:"share_of_capital_pct"`
}

type ChannelMetrics struct {
	RevenueCLP    int     `json:"revenue_clp"`
	COGSCLP       int     `json:"cogs_clp"`
	NetMarginCLP  int     `json:"net_margin_clp"`
	MarginPct     float64 `json:"margin_pct"`
	OrderOrEvents int     `json:"count"`
}

type DashboardMetrics struct {
	CapitalCostCLP          int                     `json:"capital_cost_clp"`
	PotentialRetailCLP      int                     `json:"potential_retail_clp"`
	ProjectedGrossProfitCLP int                     `json:"projected_gross_profit_clp"`
	ProjectedMarginPct      float64                 `json:"projected_margin_pct"`
	ByBrand                 []BrandCapitalBreakdown `json:"by_brand"`
	OnlineChannel           ChannelMetrics          `json:"online_channel"`
	FeriaChannel            ChannelMetrics          `json:"feria_channel"`
}
