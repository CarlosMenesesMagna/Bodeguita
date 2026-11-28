package service

import (
	"context"
	"errors"
	"fmt"
	"log"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/bodegafit/inventory-api/internal/models"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrInsufficientStock = errors.New("stock disponible insuficiente")
	ErrInvalidTransition = errors.New("transición de estado inválida")
	ErrInvalidPackRule   = errors.New("selección no cumple las reglas del pack")
	ErrNotFound          = errors.New("recurso no encontrado")
)

type InventoryService struct {
	pool *pgxpool.Pool
}

func NewInventoryService(pool *pgxpool.Pool) *InventoryService {
	return &InventoryService{pool: pool}
}

type lockedSKU struct {
	id          uuid.UUID
	skuCode     string
	brand       string
	name        string
	flavor      string
	weightGrams int
	category    string
	disponible  int
	unitCost    int
	salePrice   int
	expiresAt   *time.Time
}

func matchesRule(s *lockedSKU, r models.PackRule) bool {
	switch r.RuleType {
	case "sku":
		return r.SKUID != nil && s.id == *r.SKUID
	case "brand":
		return strings.EqualFold(strings.TrimSpace(s.brand), strings.TrimSpace(r.MatchValue))
	case "category":
		return strings.EqualFold(strings.TrimSpace(s.category), strings.TrimSpace(r.MatchValue))
	default:
		return false
	}
}

func (s *InventoryService) GetSystemSettings(ctx context.Context) (*models.SystemSettings, error) {
	cfg := &models.SystemSettings{
		ReserveExpirationMinutes: 30,
		GlobalMinStockThreshold:  25,
		ExpirationAlertDays:      30,
		TargetMarginPct:          42,
		DefaultShippingCostCLP:   4990,
		SessionDurationHours:     12,
	}

	rows, err := s.pool.Query(ctx, `SELECT key, value FROM system_settings`)
	if err != nil {
		return cfg, nil
	}
	defer rows.Close()

	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil {
			continue
		}
		switch k {
		case "reserve_expiration_minutes":
			if n, err := strconv.Atoi(v); err == nil && n > 0 {
				cfg.ReserveExpirationMinutes = n
			}
		case "global_min_stock_threshold":
			if n, err := strconv.Atoi(v); err == nil && n >= 0 {
				cfg.GlobalMinStockThreshold = n
			}
		case "expiration_alert_days":
			if n, err := strconv.Atoi(v); err == nil && n > 0 {
				cfg.ExpirationAlertDays = n
			}
		case "target_margin_pct":
			if f, err := strconv.ParseFloat(v, 64); err == nil && f >= 0 {
				cfg.TargetMarginPct = f
			}
		case "default_shipping_cost_clp":
			if n, err := strconv.Atoi(v); err == nil && n >= 0 {
				cfg.DefaultShippingCostCLP = n
			}
		case "session_duration_hours":
			if n, err := strconv.Atoi(v); err == nil && n > 0 {
				cfg.SessionDurationHours = n
			}
		}
	}
	return cfg, nil
}

func (s *InventoryService) UpdateSystemSettings(ctx context.Context, in models.SystemSettings) (*models.SystemSettings, error) {
	pairs := []struct {
		key string
		val string
	}{
		{"reserve_expiration_minutes", strconv.Itoa(maxInt(5, in.ReserveExpirationMinutes))},
		{"global_min_stock_threshold", strconv.Itoa(maxInt(0, in.GlobalMinStockThreshold))},
		{"expiration_alert_days", strconv.Itoa(maxInt(1, in.ExpirationAlertDays))},
		{"target_margin_pct", fmt.Sprintf("%.2f", in.TargetMarginPct)},
		{"default_shipping_cost_clp", strconv.Itoa(maxInt(0, in.DefaultShippingCostCLP))},
		{"session_duration_hours", strconv.Itoa(maxInt(1, in.SessionDurationHours))},
	}

	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	for _, p := range pairs {
		_, err := tx.Exec(ctx,
			`UPDATE system_settings SET value = $2, updated_at = NOW() WHERE key = $1`,
			p.key, p.val,
		)
		if err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return s.GetSystemSettings(ctx)
}

// StartExpirationWorker ejecuta un ticker en segundo plano (goroutine) que libera reservas expiradas.
func (s *InventoryService) StartExpirationWorker(ctx context.Context, interval time.Duration) {
	ticker := time.NewTicker(interval)
	go func() {
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				released, err := s.ReleaseExpiredReservations(ctx)
				if err != nil {
					log.Printf("worker expiración reservas error: %v", err)
				} else if released > 0 {
					log.Printf("worker expiración: liberadas %d reservas vencidas", released)
				}
			}
		}
	}()
}

// ReleaseExpiredReservations libera atómicamente los pedidos pendiente_pago cuya fecha reserved_until expiró.
func (s *InventoryService) ReleaseExpiredReservations(ctx context.Context) (int, error) {
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return 0, err
	}
	defer tx.Rollback(ctx)

	rows, err := tx.Query(ctx, `
		SELECT id, order_number
		FROM orders
		WHERE status = 'pendiente_pago' AND reserved_until IS NOT NULL AND reserved_until <= NOW()
		ORDER BY id ASC
		FOR UPDATE SKIP LOCKED`)
	if err != nil {
		return 0, err
	}

	type expiredOrder struct {
		id     uuid.UUID
		number string
	}
	var expired []expiredOrder
	for rows.Next() {
		var o expiredOrder
		if err := rows.Scan(&o.id, &o.number); err != nil {
			rows.Close()
			return 0, err
		}
		expired = append(expired, o)
	}
	rows.Close()

	if len(expired) == 0 {
		return 0, nil
	}

	for _, o := range expired {
		aRows, err := tx.Query(ctx,
			`SELECT sku_id, qty FROM order_sku_allocations WHERE order_id = $1 ORDER BY sku_id FOR UPDATE`,
			o.id,
		)
		if err != nil {
			return 0, err
		}
		type alloc struct {
			skuID uuid.UUID
			qty   int
		}
		var allocs []alloc
		for aRows.Next() {
			var a alloc
			if err := aRows.Scan(&a.skuID, &a.qty); err != nil {
				aRows.Close()
				return 0, err
			}
			allocs = append(allocs, a)
		}
		aRows.Close()

		for _, a := range allocs {
			_, err = tx.Exec(ctx,
				`UPDATE skus SET stock_reservado_online = stock_reservado_online - $1, updated_at = NOW() WHERE id = $2`,
				a.qty, a.skuID,
			)
			if err != nil {
				return 0, err
			}
			_, err = tx.Exec(ctx,
				`INSERT INTO stock_movements (sku_id, movement_type, delta_online, reference_id, note)
				 VALUES ($1, 'online_release', $2, $3, $4)`,
				a.skuID, -a.qty, o.id, fmt.Sprintf("Reserva expirada automáticamente (%s)", o.number),
			)
			if err != nil {
				return 0, err
			}
		}

		_, err = tx.Exec(ctx,
			`UPDATE orders SET status = 'cancelado', notes = CONCAT(notes, ' [Expirada automáticamente]'), updated_at = NOW() WHERE id = $1`,
			o.id,
		)
		if err != nil {
			return 0, err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return 0, err
	}
	return len(expired), nil
}

// CreateOrderReservation ejecuta la reserva ACID para SKUs sueltos y Packs con reglas mixtas (SKU fijo o Marca/Categoría elegible + FEFO).
func (s *InventoryService) CreateOrderReservation(ctx context.Context, in models.CreateOrderInput) (*models.Order, error) {
	if len(in.Items) == 0 {
		return nil, fmt.Errorf("el pedido debe contener al menos un ítem")
	}

	settings, _ := s.GetSystemSettings(ctx)
	reserveMins := in.ReserveMinutes
	if reserveMins <= 0 {
		reserveMins = settings.ReserveExpirationMinutes
	}

	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	// Bloqueo pesimista ordenado por UUID para evitar deadlocks bajo concurrencia
	skuRows, err := tx.Query(ctx, `
		SELECT id, sku_code, brand, name, flavor, weight_grams, category,
		       (stock_fisico - stock_reservado_online - stock_en_feria) AS disponible,
		       unit_cost_clp, sale_price_clp, expires_at
		FROM skus
		WHERE active = TRUE
		ORDER BY id ASC
		FOR UPDATE`)
	if err != nil {
		return nil, err
	}
	lockedMap := make(map[uuid.UUID]*lockedSKU)
	allLocked := make([]*lockedSKU, 0)
	for skuRows.Next() {
		var item lockedSKU
		if err := skuRows.Scan(
			&item.id, &item.skuCode, &item.brand, &item.name, &item.flavor, &item.weightGrams, &item.category,
			&item.disponible, &item.unitCost, &item.salePrice, &item.expiresAt,
		); err != nil {
			skuRows.Close()
			return nil, err
		}
		lockedMap[item.id] = &item
		allLocked = append(allLocked, &item)
	}
	skuRows.Close()

	// Orden FEFO (vencimiento más próximo primero)
	fefoSorted := make([]*lockedSKU, len(allLocked))
	copy(fefoSorted, allLocked)
	sort.Slice(fefoSorted, func(i, j int) bool {
		a, b := fefoSorted[i].expiresAt, fefoSorted[j].expiresAt
		if a == nil && b == nil {
			return fefoSorted[i].id.String() < fefoSorted[j].id.String()
		}
		if a == nil {
			return false
		}
		if b == nil {
			return true
		}
		if !a.Equal(*b) {
			return a.Before(*b)
		}
		return fefoSorted[i].id.String() < fefoSorted[j].id.String()
	})

	skuDemand := make(map[uuid.UUID]int)
	var orderItems []models.OrderItem
	totalCLP := 0

	for _, item := range in.Items {
		if item.Quantity <= 0 {
			return nil, fmt.Errorf("cantidad inválida")
		}

		switch item.ItemType {
		case "sku":
			if item.SKUID == nil {
				return nil, fmt.Errorf("sku_id requerido")
			}
			sku, ok := lockedMap[*item.SKUID]
			if !ok {
				return nil, ErrNotFound
			}
			if sku.disponible < item.Quantity {
				return nil, fmt.Errorf("%w para %s %s %s (%dg) (disponible: %d, solicitado: %d)",
					ErrInsufficientStock, sku.brand, sku.name, sku.flavor, sku.weightGrams, sku.disponible, item.Quantity)
			}
			sku.disponible -= item.Quantity
			skuDemand[sku.id] += item.Quantity
			totalCLP += sku.salePrice * item.Quantity
			orderItems = append(orderItems, models.OrderItem{
				ID:           uuid.New(),
				ItemType:     "sku",
				SKUID:        item.SKUID,
				ItemName:     fmt.Sprintf("%s %s %s %dg", sku.brand, sku.name, sku.flavor, sku.weightGrams),
				Quantity:     item.Quantity,
				UnitPriceCLP: sku.salePrice,
			})

		case "pack":
			if item.PackID == nil {
				return nil, fmt.Errorf("pack_id requerido")
			}
			var packName string
			var packPrice int
			err := tx.QueryRow(ctx,
				`SELECT name, sale_price_clp FROM packs WHERE id = $1 AND active = TRUE`,
				*item.PackID,
			).Scan(&packName, &packPrice)
			if err != nil {
				return nil, ErrNotFound
			}

			ruleRows, err := tx.Query(ctx,
				`SELECT id, pack_id, rule_type, sku_id, match_value, required_qty
				 FROM pack_rules WHERE pack_id = $1 ORDER BY created_at ASC`,
				*item.PackID,
			)
			if err != nil {
				return nil, err
			}
			var rules []models.PackRule
			for ruleRows.Next() {
				var r models.PackRule
				if err := ruleRows.Scan(&r.ID, &r.PackID, &r.RuleType, &r.SKUID, &r.MatchValue, &r.RequiredQty); err != nil {
					ruleRows.Close()
					return nil, err
				}
				rules = append(rules, r)
			}
			ruleRows.Close()
			if len(rules) == 0 {
				return nil, fmt.Errorf("%w: el pack no tiene reglas configuradas", ErrInvalidPackRule)
			}

			orderItem := models.OrderItem{
				ID:           uuid.New(),
				ItemType:     "pack",
				PackID:       item.PackID,
				ItemName:     packName,
				Quantity:     item.Quantity,
				UnitPriceCLP: packPrice,
				AutoFill:     item.AutoFill || len(item.Selections) == 0,
			}

			// Primero: asignar automáticamente cualquier regla fija por SKU específico si auto_fill está activo,
			// o validar las selecciones manuales contra todas las reglas (fijas y flexibles).
			if orderItem.AutoFill {
				for _, rule := range rules {
					needed := rule.RequiredQty * item.Quantity
					if rule.RuleType == "sku" && rule.SKUID != nil {
						sku, ok := lockedMap[*rule.SKUID]
						if !ok {
							return nil, ErrNotFound
						}
						if sku.disponible < needed {
							return nil, fmt.Errorf("%w para SKU fijo %s %s %s (%dg)",
								ErrInsufficientStock, sku.brand, sku.name, sku.flavor, sku.weightGrams)
						}
						sku.disponible -= needed
						skuDemand[sku.id] += needed
						ruleIDCopy := rule.ID
						orderItem.Selections = append(orderItem.Selections, models.OrderItemSelection{
							ID:          uuid.New(),
							RuleID:      &ruleIDCopy,
							SKUID:       sku.id,
							SKUCode:     sku.skuCode,
							Brand:       sku.brand,
							Name:        sku.name,
							Flavor:      sku.flavor,
							WeightGrams: sku.weightGrams,
							ExpiresAt:   sku.expiresAt,
							Quantity:    needed,
						})
					} else {
						remaining := needed
						for _, candidate := range fefoSorted {
							if remaining == 0 {
								break
							}
							if candidate.disponible <= 0 || !matchesRule(candidate, rule) {
								continue
							}
							take := candidate.disponible
							if take > remaining {
								take = remaining
							}
							candidate.disponible -= take
							remaining -= take
							skuDemand[candidate.id] += take
							ruleIDCopy := rule.ID
							orderItem.Selections = append(orderItem.Selections, models.OrderItemSelection{
								ID:          uuid.New(),
								RuleID:      &ruleIDCopy,
								SKUID:       candidate.id,
								SKUCode:     candidate.skuCode,
								Brand:       candidate.brand,
								Name:        candidate.name,
								Flavor:      candidate.flavor,
								WeightGrams: candidate.weightGrams,
								ExpiresAt:   candidate.expiresAt,
								Quantity:    take,
							})
						}
						if remaining > 0 {
							return nil, fmt.Errorf("%w para regla %s: faltan %d unidades en FEFO",
								ErrInsufficientStock, rule.MatchValue, remaining)
						}
					}
				}
			} else {
				// Modo selección explícita: validar reglas por SKU específico y reglas por marca/categoría
				ruleTotals := make(map[uuid.UUID]int, len(rules))

				// Asignar automáticamente reglas fijas tipo "sku" si el cliente solo envió las cuotas elegibles
				for _, rule := range rules {
					if rule.RuleType != "sku" || rule.SKUID == nil {
						continue
					}
					hasExplicitForRule := false
					for _, sel := range item.Selections {
						if (sel.RuleID != nil && *sel.RuleID == rule.ID) || sel.SKUID == *rule.SKUID {
							hasExplicitForRule = true
							break
						}
					}
					if !hasExplicitForRule {
						needed := rule.RequiredQty * item.Quantity
						sku, ok := lockedMap[*rule.SKUID]
						if !ok {
							return nil, ErrNotFound
						}
						if sku.disponible < needed {
							return nil, fmt.Errorf("%w para SKU obligatorio %s %s", ErrInsufficientStock, sku.brand, sku.flavor)
						}
						sku.disponible -= needed
						skuDemand[sku.id] += needed
						ruleTotals[rule.ID] += needed
						ruleIDCopy := rule.ID
						orderItem.Selections = append(orderItem.Selections, models.OrderItemSelection{
							ID:          uuid.New(),
							RuleID:      &ruleIDCopy,
							SKUID:       sku.id,
							SKUCode:     sku.skuCode,
							Brand:       sku.brand,
							Name:        sku.name,
							Flavor:      sku.flavor,
							WeightGrams: sku.weightGrams,
							ExpiresAt:   sku.expiresAt,
							Quantity:    needed,
						})
					}
				}

				for _, sel := range item.Selections {
					if sel.Quantity <= 0 {
						return nil, fmt.Errorf("%w: cantidad debe ser positiva", ErrInvalidPackRule)
					}
					sku, ok := lockedMap[sel.SKUID]
					if !ok {
						return nil, fmt.Errorf("%w: SKU inválido", ErrInvalidPackRule)
					}
					var matchedRule *models.PackRule
					for i := range rules {
						if sel.RuleID != nil && rules[i].ID != *sel.RuleID {
							continue
						}
						if matchesRule(sku, rules[i]) {
							matchedRule = &rules[i]
							break
						}
					}
					if matchedRule == nil {
						return nil, fmt.Errorf("%w: %s %s %s (%dg) no cumple ninguna regla del pack",
							ErrInvalidPackRule, sku.brand, sku.name, sku.flavor, sku.weightGrams)
					}
					if sku.disponible < sel.Quantity {
						return nil, fmt.Errorf("%w para %s %s %s (%dg)",
							ErrInsufficientStock, sku.brand, sku.name, sku.flavor, sku.weightGrams)
					}
					sku.disponible -= sel.Quantity
					skuDemand[sku.id] += sel.Quantity
					ruleTotals[matchedRule.ID] += sel.Quantity
					ruleIDCopy := matchedRule.ID
					orderItem.Selections = append(orderItem.Selections, models.OrderItemSelection{
						ID:          uuid.New(),
						RuleID:      &ruleIDCopy,
						SKUID:       sku.id,
						SKUCode:     sku.skuCode,
						Brand:       sku.brand,
						Name:        sku.name,
						Flavor:      sku.flavor,
						WeightGrams: sku.weightGrams,
						ExpiresAt:   sku.expiresAt,
						Quantity:    sel.Quantity,
					})
				}

				for _, rule := range rules {
					expected := rule.RequiredQty * item.Quantity
					if ruleTotals[rule.ID] != expected {
						return nil, fmt.Errorf("%w: la regla %s exige %d u. y se recibieron %d",
							ErrInvalidPackRule, rule.MatchValue, expected, ruleTotals[rule.ID])
					}
				}
			}

			totalCLP += packPrice * item.Quantity
			orderItems = append(orderItems, orderItem)

		default:
			return nil, fmt.Errorf("item_type inválido: %s", item.ItemType)
		}
	}

	orderID := uuid.New()
	orderNumber := fmt.Sprintf("BF-%s", strings.ToUpper(orderID.String()[:8]))
	reservedUntil := time.Now().Add(time.Duration(reserveMins) * time.Minute)

	_, err = tx.Exec(ctx,
		`INSERT INTO orders (id, order_number, channel, customer_name, customer_phone, shipping_region, shipping_address, status, total_clp, notes, reserved_until)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, 'pendiente_pago', $8, $9, $10)`,
		orderID, orderNumber, in.Channel, in.CustomerName, in.CustomerPhone, in.ShippingRegion, in.ShippingAddress, totalCLP, in.Notes, reservedUntil,
	)
	if err != nil {
		return nil, err
	}

	for _, oi := range orderItems {
		_, err = tx.Exec(ctx,
			`INSERT INTO order_items (id, order_id, item_type, sku_id, pack_id, item_name, quantity, unit_price_clp, auto_fill)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
			oi.ID, orderID, oi.ItemType, oi.SKUID, oi.PackID, oi.ItemName, oi.Quantity, oi.UnitPriceCLP, oi.AutoFill,
		)
		if err != nil {
			return nil, err
		}
		for _, sel := range oi.Selections {
			_, err = tx.Exec(ctx,
				`INSERT INTO order_item_selections (id, order_item_id, rule_id, sku_id, quantity)
				 VALUES ($1, $2, $3, $4, $5)`,
				sel.ID, oi.ID, sel.RuleID, sel.SKUID, sel.Quantity,
			)
			if err != nil {
				return nil, err
			}
		}
	}

	skuIDs := make([]uuid.UUID, 0, len(skuDemand))
	for id := range skuDemand {
		skuIDs = append(skuIDs, id)
	}
	sort.Slice(skuIDs, func(i, j int) bool { return skuIDs[i].String() < skuIDs[j].String() })

	for _, id := range skuIDs {
		qty := skuDemand[id]
		cost := lockedMap[id].unitCost
		_, err = tx.Exec(ctx,
			`INSERT INTO order_sku_allocations (order_id, sku_id, qty, unit_cost_clp) VALUES ($1, $2, $3, $4)`,
			orderID, id, qty, cost,
		)
		if err != nil {
			return nil, err
		}
		_, err = tx.Exec(ctx,
			`UPDATE skus SET stock_reservado_online = stock_reservado_online + $1, updated_at = NOW() WHERE id = $2`,
			qty, id,
		)
		if err != nil {
			return nil, err
		}
		_, err = tx.Exec(ctx,
			`INSERT INTO stock_movements (sku_id, movement_type, delta_online, reference_id, note)
			 VALUES ($1, 'online_reserve', $2, $3, $4)`,
			id, qty, orderID, fmt.Sprintf("Reserva pedido %s", orderNumber),
		)
		if err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}

	return &models.Order{
		ID:              orderID,
		OrderNumber:     orderNumber,
		Channel:         in.Channel,
		CustomerName:    in.CustomerName,
		CustomerPhone:   in.CustomerPhone,
		ShippingRegion:  in.ShippingRegion,
		ShippingAddress: in.ShippingAddress,
		Status:          models.OrderPendingPayment,
		TotalCLP:        totalCLP,
		Notes:           in.Notes,
		ReservedUntil:   &reservedUntil,
		CreatedAt:       time.Now(),
		Items:           orderItems,
	}, nil
}

func (s *InventoryService) ConfirmOrderPayment(ctx context.Context, orderID uuid.UUID, proofRef string) error {
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	var status models.OrderStatus
	err = tx.QueryRow(ctx, `SELECT status FROM orders WHERE id = $1 FOR UPDATE`, orderID).Scan(&status)
	if err != nil {
		return ErrNotFound
	}
	if status != models.OrderPendingPayment {
		return fmt.Errorf("%w: el pedido ya está en estado %s", ErrInvalidTransition, status)
	}

	rows, err := tx.Query(ctx,
		`SELECT sku_id, qty FROM order_sku_allocations WHERE order_id = $1 ORDER BY sku_id FOR UPDATE`,
		orderID,
	)
	if err != nil {
		return err
	}
	type alloc struct {
		skuID uuid.UUID
		qty   int
	}
	var allocs []alloc
	for rows.Next() {
		var a alloc
		if err := rows.Scan(&a.skuID, &a.qty); err != nil {
			rows.Close()
			return err
		}
		allocs = append(allocs, a)
	}
	rows.Close()

	for _, a := range allocs {
		_, err = tx.Exec(ctx,
			`UPDATE skus
			 SET stock_fisico = stock_fisico - $1,
			     stock_reservado_online = stock_reservado_online - $1,
			     updated_at = NOW()
			 WHERE id = $2`,
			a.qty, a.skuID,
		)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx,
			`INSERT INTO stock_movements (sku_id, movement_type, delta_fisico, delta_online, reference_id, note)
			 VALUES ($1, 'online_confirm', $2, $2, $3, 'Pago confirmado')`,
			a.skuID, -a.qty, orderID,
		)
		if err != nil {
			return err
		}
	}

	_, err = tx.Exec(ctx,
		`UPDATE orders
		 SET status = 'pagado', payment_proof_ref = COALESCE(NULLIF($2, ''), payment_proof_ref),
		     paid_at = NOW(), updated_at = NOW()
		 WHERE id = $1`,
		orderID, proofRef,
	)
	if err != nil {
		return err
	}

	return tx.Commit(ctx)
}

func (s *InventoryService) CancelOrder(ctx context.Context, orderID uuid.UUID) error {
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	var status models.OrderStatus
	err = tx.QueryRow(ctx, `SELECT status FROM orders WHERE id = $1 FOR UPDATE`, orderID).Scan(&status)
	if err != nil {
		return ErrNotFound
	}
	if status == models.OrderDispatched || status == models.OrderCancelled {
		return ErrInvalidTransition
	}

	rows, err := tx.Query(ctx, `SELECT sku_id, qty FROM order_sku_allocations WHERE order_id = $1 ORDER BY sku_id FOR UPDATE`, orderID)
	if err != nil {
		return err
	}
	type alloc struct {
		skuID uuid.UUID
		qty   int
	}
	var allocs []alloc
	for rows.Next() {
		var a alloc
		if err := rows.Scan(&a.skuID, &a.qty); err != nil {
			rows.Close()
			return err
		}
		allocs = append(allocs, a)
	}
	rows.Close()

	for _, a := range allocs {
		if status == models.OrderPendingPayment {
			_, err = tx.Exec(ctx,
				`UPDATE skus SET stock_reservado_online = stock_reservado_online - $1, updated_at = NOW() WHERE id = $2`,
				a.qty, a.skuID,
			)
			if err != nil {
				return err
			}
			_, err = tx.Exec(ctx,
				`INSERT INTO stock_movements (sku_id, movement_type, delta_online, reference_id, note)
				 VALUES ($1, 'online_release', $2, $3, 'Reserva cancelada')`,
				a.skuID, -a.qty, orderID,
			)
		} else if status == models.OrderPaid {
			_, err = tx.Exec(ctx,
				`UPDATE skus SET stock_fisico = stock_fisico + $1, updated_at = NOW() WHERE id = $2`,
				a.qty, a.skuID,
			)
			if err != nil {
				return err
			}
			_, err = tx.Exec(ctx,
				`INSERT INTO stock_movements (sku_id, movement_type, delta_fisico, reference_id, note)
				 VALUES ($1, 'restock', $2, $3, 'Devolución por pedido cancelado')`,
				a.skuID, a.qty, orderID,
			)
		}
		if err != nil {
			return err
		}
	}

	_, err = tx.Exec(ctx, `UPDATE orders SET status = 'cancelado', updated_at = NOW() WHERE id = $1`, orderID)
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *InventoryService) OpenFeriaSession(ctx context.Context, userID uuid.UUID, in models.OpenFeriaInput) (*models.FeriaSession, error) {
	if len(in.Items) == 0 {
		return nil, fmt.Errorf("debe cargar al menos un SKU a la feria")
	}
	if in.Location == "" {
		in.Location = "Feria Libre Colina"
	}

	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	sort.Slice(in.Items, func(i, j int) bool { return in.Items[i].SKUID.String() < in.Items[j].SKUID.String() })

	sessionID := uuid.New()
	_, err = tx.Exec(ctx,
		`INSERT INTO feria_sessions (id, location, status, opened_by, notes) VALUES ($1, $2, 'abierta', $3, $4)`,
		sessionID, in.Location, userID, in.Notes,
	)
	if err != nil {
		return nil, err
	}

	var resultItems []models.FeriaItem
	for _, it := range in.Items {
		if it.LoadedQty <= 0 {
			return nil, fmt.Errorf("loaded_qty debe ser positivo")
		}
		var skuCode, brand, name, flavor string
		var weightGrams, fisico, online, feria, unitCost, salePrice int
		err := tx.QueryRow(ctx,
			`SELECT sku_code, brand, name, flavor, weight_grams, stock_fisico, stock_reservado_online, stock_en_feria, unit_cost_clp, sale_price_clp
			 FROM skus WHERE id = $1 FOR UPDATE`,
			it.SKUID,
		).Scan(&skuCode, &brand, &name, &flavor, &weightGrams, &fisico, &online, &feria, &unitCost, &salePrice)
		if err != nil {
			return nil, ErrNotFound
		}
		disponible := fisico - online - feria
		if disponible < it.LoadedQty {
			return nil, fmt.Errorf("%w para %s (disponible: %d, cargado: %d)", ErrInsufficientStock, name, disponible, it.LoadedQty)
		}

		_, err = tx.Exec(ctx,
			`UPDATE skus SET stock_en_feria = stock_en_feria + $1, updated_at = NOW() WHERE id = $2`,
			it.LoadedQty, it.SKUID,
		)
		if err != nil {
			return nil, err
		}
		_, err = tx.Exec(ctx,
			`INSERT INTO feria_items (session_id, sku_id, loaded_qty, unit_cost_clp, unit_price_clp) VALUES ($1, $2, $3, $4, $5)`,
			sessionID, it.SKUID, it.LoadedQty, unitCost, salePrice,
		)
		if err != nil {
			return nil, err
		}
		_, err = tx.Exec(ctx,
			`INSERT INTO stock_movements (sku_id, movement_type, delta_feria, reference_id, note)
			 VALUES ($1, 'feria_load', $2, $3, $4)`,
			it.SKUID, it.LoadedQty, sessionID, fmt.Sprintf("Carga %s", in.Location),
		)
		if err != nil {
			return nil, err
		}

		resultItems = append(resultItems, models.FeriaItem{
			SKUID:        it.SKUID,
			SKUCode:      skuCode,
			Brand:        brand,
			Name:         name,
			Flavor:       flavor,
			WeightGrams:  weightGrams,
			LoadedQty:    it.LoadedQty,
			UnitCostCLP:  unitCost,
			UnitPriceCLP: salePrice,
		})
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}

	return &models.FeriaSession{
		ID:          sessionID,
		Location:    in.Location,
		SessionDate: time.Now().Format("2006-01-02"),
		Status:      "abierta",
		Notes:       in.Notes,
		OpenedAt:    time.Now(),
		Items:       resultItems,
	}, nil
}

func (s *InventoryService) CloseFeriaSession(ctx context.Context, sessionID, userID uuid.UUID, in models.CloseFeriaInput) (int, error) {
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return 0, err
	}
	defer tx.Rollback(ctx)

	var status string
	err = tx.QueryRow(ctx, `SELECT status FROM feria_sessions WHERE id = $1 FOR UPDATE`, sessionID).Scan(&status)
	if err != nil {
		return 0, ErrNotFound
	}
	if status != "abierta" {
		return 0, fmt.Errorf("%w: la jornada ya fue cerrada", ErrInvalidTransition)
	}

	leftovers := make(map[uuid.UUID]int, len(in.Items))
	for _, it := range in.Items {
		if it.LeftoverQty < 0 {
			return 0, fmt.Errorf("sobrante no puede ser negativo")
		}
		leftovers[it.SKUID] = it.LeftoverQty
	}

	rows, err := tx.Query(ctx,
		`SELECT sku_id, loaded_qty, unit_price_clp FROM feria_items WHERE session_id = $1 ORDER BY sku_id FOR UPDATE`,
		sessionID,
	)
	if err != nil {
		return 0, err
	}
	type itemRow struct {
		skuID     uuid.UUID
		loaded    int
		unitPrice int
	}
	var loadedItems []itemRow
	for rows.Next() {
		var r itemRow
		if err := rows.Scan(&r.skuID, &r.loaded, &r.unitPrice); err != nil {
			rows.Close()
			return 0, err
		}
		loadedItems = append(loadedItems, r)
	}
	rows.Close()

	estimatedRevenue := 0
	for _, item := range loadedItems {
		leftover, ok := leftovers[item.skuID]
		if !ok {
			leftover = 0
		}
		if leftover > item.loaded {
			return 0, fmt.Errorf("sobrante (%d) excede lo cargado (%d)", leftover, item.loaded)
		}
		sold := item.loaded - leftover
		estimatedRevenue += sold * item.unitPrice

		_, err = tx.Exec(ctx,
			`UPDATE feria_items SET leftover_qty = $1 WHERE session_id = $2 AND sku_id = $3`,
			leftover, sessionID, item.skuID,
		)
		if err != nil {
			return 0, err
		}

		_, err = tx.Exec(ctx,
			`UPDATE skus
			 SET stock_fisico = stock_fisico - $1,
			     stock_en_feria = stock_en_feria - $2,
			     updated_at = NOW()
			 WHERE id = $3`,
			sold, item.loaded, item.skuID,
		)
		if err != nil {
			return 0, err
		}

		if sold > 0 {
			_, err = tx.Exec(ctx,
				`INSERT INTO stock_movements (sku_id, movement_type, delta_fisico, delta_feria, reference_id, note)
				 VALUES ($1, 'feria_sale', $2, $2, $3, 'Venta cierre feria (conteo inverso)')`,
				item.skuID, -sold, sessionID,
			)
			if err != nil {
				return 0, err
			}
		}
		if leftover > 0 {
			_, err = tx.Exec(ctx,
				`INSERT INTO stock_movements (sku_id, movement_type, delta_feria, reference_id, note)
				 VALUES ($1, 'feria_return', $2, $3, 'Reintegro sobrante feria a stock disponible')`,
				item.skuID, -leftover, sessionID,
			)
			if err != nil {
				return 0, err
			}
		}
	}

	_, err = tx.Exec(ctx,
		`UPDATE feria_sessions
		 SET status = 'cerrada', closed_by = $2, estimated_revenue_clp = $3,
		     notes = COALESCE(NULLIF($4, ''), notes), closed_at = NOW()
		 WHERE id = $1`,
		sessionID, userID, estimatedRevenue, in.Notes,
	)
	if err != nil {
		return 0, err
	}

	return estimatedRevenue, tx.Commit(ctx)
}

func (s *InventoryService) GetDashboardMetrics(ctx context.Context, from, to time.Time) (*models.DashboardMetrics, error) {
	out := &models.DashboardMetrics{}

	bRows, err := s.pool.Query(ctx, `
		SELECT brand,
		       SUM(stock_fisico)::int AS total_units,
		       SUM(stock_fisico * unit_cost_clp)::int AS cost_clp,
		       SUM(stock_fisico * sale_price_clp)::int AS retail_clp
		FROM skus
		WHERE active = TRUE
		GROUP BY brand
		ORDER BY cost_clp DESC`)
	if err != nil {
		return nil, err
	}
	defer bRows.Close()

	for bRows.Next() {
		var b models.BrandCapitalBreakdown
		if err := bRows.Scan(&b.Brand, &b.TotalUnits, &b.CostCapitalCLP, &b.RetailValueCLP); err != nil {
			return nil, err
		}
		out.CapitalCostCLP += b.CostCapitalCLP
		out.PotentialRetailCLP += b.RetailValueCLP
		out.ByBrand = append(out.ByBrand, b)
	}

	out.ProjectedGrossProfitCLP = out.PotentialRetailCLP - out.CapitalCostCLP
	if out.PotentialRetailCLP > 0 {
		out.ProjectedMarginPct = float64(out.ProjectedGrossProfitCLP) * 100.0 / float64(out.PotentialRetailCLP)
	}
	for i := range out.ByBrand {
		if out.CapitalCostCLP > 0 {
			out.ByBrand[i].ShareOfCapitalPct = float64(out.ByBrand[i].CostCapitalCLP) * 100.0 / float64(out.CapitalCostCLP)
		}
	}

	// Rendimiento Online en el rango
	err = s.pool.QueryRow(ctx, `
		SELECT COUNT(DISTINCT o.id)::int,
		       COALESCE(SUM(o.total_clp), 0)::int,
		       COALESCE((
		         SELECT SUM(osa.qty * osa.unit_cost_clp)
		         FROM order_sku_allocations osa
		         JOIN orders o2 ON o2.id = osa.order_id
		         WHERE o2.status IN ('pagado', 'despachado')
		           AND o2.created_at >= $1 AND o2.created_at <= $2
		       ), 0)::int
		FROM orders o
		WHERE o.status IN ('pagado', 'despachado')
		  AND o.created_at >= $1 AND o.created_at <= $2`,
		from, to,
	).Scan(&out.OnlineChannel.OrderOrEvents, &out.OnlineChannel.RevenueCLP, &out.OnlineChannel.COGSCLP)
	if err != nil {
		return nil, err
	}
	out.OnlineChannel.NetMarginCLP = out.OnlineChannel.RevenueCLP - out.OnlineChannel.COGSCLP
	if out.OnlineChannel.RevenueCLP > 0 {
		out.OnlineChannel.MarginPct = float64(out.OnlineChannel.NetMarginCLP) * 100.0 / float64(out.OnlineChannel.RevenueCLP)
	}

	// Rendimiento Feria en el rango
	err = s.pool.QueryRow(ctx, `
		SELECT COUNT(DISTINCT fs.id)::int,
		       COALESCE(SUM(fs.estimated_revenue_clp), 0)::int,
		       COALESCE((
		         SELECT SUM(fi.sold_qty * fi.unit_cost_clp)
		         FROM feria_items fi
		         JOIN feria_sessions fs2 ON fs2.id = fi.session_id
		         WHERE fs2.status = 'cerrada'
		           AND fs2.opened_at >= $1 AND fs2.opened_at <= $2
		       ), 0)::int
		FROM feria_sessions fs
		WHERE fs.status = 'cerrada'
		  AND fs.opened_at >= $1 AND fs.opened_at <= $2`,
		from, to,
	).Scan(&out.FeriaChannel.OrderOrEvents, &out.FeriaChannel.RevenueCLP, &out.FeriaChannel.COGSCLP)
	if err != nil {
		return nil, err
	}
	out.FeriaChannel.NetMarginCLP = out.FeriaChannel.RevenueCLP - out.FeriaChannel.COGSCLP
	if out.FeriaChannel.RevenueCLP > 0 {
		out.FeriaChannel.MarginPct = float64(out.FeriaChannel.NetMarginCLP) * 100.0 / float64(out.FeriaChannel.RevenueCLP)
	}

	return out, nil
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
