package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/bodegafit/inventory-api/internal/auth"
	"github.com/bodegafit/inventory-api/internal/models"
	"github.com/bodegafit/inventory-api/internal/service"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Handler struct {
	pool *pgxpool.Pool
	svc  *service.InventoryService
	auth *auth.Manager
}

func NewHandler(pool *pgxpool.Pool, svc *service.InventoryService, authMgr *auth.Manager) *Handler {
	return &Handler{pool: pool, svc: svc, auth: authMgr}
}

func (h *Handler) Login(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "JSON inválido")
		return
	}

	var u models.User
	err := h.pool.QueryRow(r.Context(),
		`SELECT id, email, full_name, role, password_hash, active FROM users WHERE email = $1`,
		req.Email,
	).Scan(&u.ID, &u.Email, &u.FullName, &u.Role, &u.PasswordHash, &u.Active)
	if err != nil || !u.Active || !auth.VerifyPassword(u.PasswordHash, req.Password) {
		writeError(w, http.StatusUnauthorized, "credenciales incorrectas")
		return
	}

	settings, _ := h.svc.GetSystemSettings(r.Context())
	token, err := h.auth.IssueToken(u.ID, u.Email, u.FullName, u.Role, settings.SessionDurationHours)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "error emitiendo sesión")
		return
	}

	h.auth.SetSessionCookie(w, token, settings.SessionDurationHours)
	writeJSON(w, http.StatusOK, map[string]any{"token": token, "user": u})
}

func (h *Handler) Logout(w http.ResponseWriter, r *http.Request) {
	h.auth.ClearSessionCookie(w)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) ChangePassword(w http.ResponseWriter, r *http.Request) {
	claims := auth.UserFromContext(r.Context())
	var req struct {
		CurrentPassword string `json:"current_password"`
		NewPassword     string `json:"new_password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || len(req.NewPassword) < 6 {
		writeError(w, http.StatusBadRequest, "la nueva contraseña debe tener al menos 6 caracteres")
		return
	}

	var currentHash string
	err := h.pool.QueryRow(r.Context(), `SELECT password_hash FROM users WHERE id = $1`, claims.UserID).Scan(&currentHash)
	if err != nil || !auth.VerifyPassword(currentHash, req.CurrentPassword) {
		writeError(w, http.StatusUnauthorized, "contraseña actual incorrecta")
		return
	}

	newHash, err := auth.HashPassword(req.NewPassword)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "error generando hash")
		return
	}
	_, err = h.pool.Exec(r.Context(), `UPDATE users SET password_hash = $1 WHERE id = $2`, newHash, claims.UserID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "error actualizando contraseña")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) ListSKUs(w http.ResponseWriter, r *http.Request) {
	rows, err := h.pool.Query(r.Context(), `
		SELECT id, sku_code, brand, name, flavor, weight_grams, category,
		       stock_fisico, stock_reservado_online, stock_en_feria,
		       (stock_fisico - stock_reservado_online - stock_en_feria) AS stock_disponible,
		       min_stock, unit_cost_clp, sale_price_clp, expires_at, active, updated_at
		FROM skus
		WHERE active = TRUE
		ORDER BY brand ASC, expires_at ASC NULLS LAST`)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer rows.Close()

	skus := make([]models.SKU, 0)
	for rows.Next() {
		var s models.SKU
		if err := rows.Scan(
			&s.ID, &s.SKUCode, &s.Brand, &s.Name, &s.Flavor, &s.WeightGrams, &s.Category,
			&s.StockFisico, &s.StockReservadoOnline, &s.StockEnFeria, &s.StockDisponible,
			&s.MinStock, &s.UnitCostCLP, &s.SalePriceCLP, &s.ExpiresAt, &s.Active, &s.UpdatedAt,
		); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		skus = append(skus, s)
	}
	writeJSON(w, http.StatusOK, map[string]any{"skus": skus})
}

func (h *Handler) CreateSKU(w http.ResponseWriter, r *http.Request) {
	var in struct {
		SKUCode      string  `json:"sku_code"`
		Brand        string  `json:"brand"`
		Name         string  `json:"name"`
		Flavor       string  `json:"flavor"`
		WeightGrams  int     `json:"weight_grams"`
		Category     string  `json:"category"`
		StockFisico  int     `json:"stock_fisico"`
		MinStock     int     `json:"min_stock"`
		UnitCostCLP  int     `json:"unit_cost_clp"`
		SalePriceCLP int     `json:"sale_price_clp"`
		ExpiresAt    *string `json:"expires_at"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.SKUCode == "" || in.Brand == "" || in.Name == "" {
		writeError(w, http.StatusBadRequest, "sku_code, brand y name son obligatorios")
		return
	}
	if in.WeightGrams <= 0 {
		in.WeightGrams = 30
	}
	if in.SalePriceCLP <= 0 {
		in.SalePriceCLP = 1000
	}

	var id uuid.UUID
	err := h.pool.QueryRow(r.Context(), `
		INSERT INTO skus (sku_code, brand, name, flavor, weight_grams, category, stock_fisico, min_stock, unit_cost_clp, sale_price_clp, expires_at)
		VALUES (UPPER(TRIM($1)), TRIM($2), TRIM($3), COALESCE(NULLIF(TRIM($4), ''), 'Original'), $5, COALESCE(NULLIF(TRIM($6), ''), 'Snack saludable'), $7, $8, $9, $10, $11::date)
		RETURNING id`,
		in.SKUCode, in.Brand, in.Name, in.Flavor, in.WeightGrams, in.Category,
		in.StockFisico, in.MinStock, in.UnitCostCLP, in.SalePriceCLP, in.ExpiresAt,
	).Scan(&id)
	if err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"id": id})
}

func (h *Handler) UpdateSKU(w http.ResponseWriter, r *http.Request) {
	skuID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "id inválido")
		return
	}
	var in struct {
		Brand        *string `json:"brand"`
		Name         *string `json:"name"`
		Flavor       *string `json:"flavor"`
		WeightGrams  *int    `json:"weight_grams"`
		Category     *string `json:"category"`
		MinStock     *int    `json:"min_stock"`
		UnitCostCLP  *int    `json:"unit_cost_clp"`
		SalePriceCLP *int    `json:"sale_price_clp"`
		ExpiresAt    *string `json:"expires_at"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "JSON inválido")
		return
	}
	cmd, err := h.pool.Exec(r.Context(), `
		UPDATE skus SET
			brand = COALESCE(NULLIF(TRIM($2), ''), brand),
			name = COALESCE(NULLIF(TRIM($3), ''), name),
			flavor = COALESCE(NULLIF(TRIM($4), ''), flavor),
			weight_grams = COALESCE($5, weight_grams),
			category = COALESCE(NULLIF(TRIM($6), ''), category),
			min_stock = COALESCE($7, min_stock),
			unit_cost_clp = COALESCE($8, unit_cost_clp),
			sale_price_clp = COALESCE($9, sale_price_clp),
			expires_at = COALESCE($10::date, expires_at),
			updated_at = NOW()
		WHERE id = $1 AND active = TRUE`,
		skuID, in.Brand, in.Name, in.Flavor, in.WeightGrams, in.Category,
		in.MinStock, in.UnitCostCLP, in.SalePriceCLP, in.ExpiresAt,
	)
	if err != nil || cmd.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "SKU no encontrado o datos inválidos")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) DeleteSKU(w http.ResponseWriter, r *http.Request) {
	skuID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "id inválido")
		return
	}
	cmd, err := h.pool.Exec(r.Context(), `
		UPDATE skus SET active = FALSE, updated_at = NOW()
		WHERE id = $1 AND active = TRUE AND stock_reservado_online = 0 AND stock_en_feria = 0`,
		skuID,
	)
	if err != nil || cmd.RowsAffected() == 0 {
		writeError(w, http.StatusConflict, "no se puede dar de baja: SKU inexistente o con stock bloqueado")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

func (h *Handler) AdjustSKU(w http.ResponseWriter, r *http.Request) {
	skuID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "id inválido")
		return
	}
	var in struct {
		Delta  int    `json:"delta"`
		Reason string `json:"reason"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.Delta == 0 {
		writeError(w, http.StatusBadRequest, "delta distinto de 0 requerido")
		return
	}

	tx, err := h.pool.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer tx.Rollback(r.Context())

	var fisico, online, feria int
	err = tx.QueryRow(r.Context(),
		`SELECT stock_fisico, stock_reservado_online, stock_en_feria FROM skus WHERE id = $1 AND active = TRUE FOR UPDATE`,
		skuID,
	).Scan(&fisico, &online, &feria)
	if err != nil {
		writeError(w, http.StatusNotFound, "SKU no encontrado")
		return
	}
	if fisico+in.Delta < online+feria {
		writeError(w, http.StatusConflict, "ajuste inválido: excede stock comprometido online + feria")
		return
	}

	_, err = tx.Exec(r.Context(),
		`UPDATE skus SET stock_fisico = stock_fisico + $1, updated_at = NOW() WHERE id = $2`,
		in.Delta, skuID,
	)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	movType := "restock"
	if in.Delta < 0 {
		movType = "merma"
	}
	_, err = tx.Exec(r.Context(),
		`INSERT INTO stock_movements (sku_id, movement_type, delta_fisico, note) VALUES ($1, $2, $3, $4)`,
		skuID, movType, in.Delta, in.Reason,
	)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) ListPacks(w http.ResponseWriter, r *http.Request) {
	includeInactive := r.URL.Query().Get("includeInactive") == "true"
	rows, err := h.pool.Query(r.Context(), `
		SELECT id, pack_code, name, description, sale_price_clp, active, created_at
		FROM packs
		WHERE ($1::boolean = TRUE OR active = TRUE)
		ORDER BY name ASC`, includeInactive)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer rows.Close()

	packs := make([]models.Pack, 0)
	for rows.Next() {
		var p models.Pack
		if err := rows.Scan(&p.ID, &p.PackCode, &p.Name, &p.Description, &p.SalePriceCLP, &p.Active, &p.CreatedAt); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		packs = append(packs, p)
	}
	rows.Close()

	for i := range packs {
		rRows, err := h.pool.Query(r.Context(),
			`SELECT id, pack_id, rule_type, sku_id, match_value, required_qty
			 FROM pack_rules WHERE pack_id = $1 ORDER BY created_at ASC`,
			packs[i].ID,
		)
		if err == nil {
			for rRows.Next() {
				var rule models.PackRule
				if err := rRows.Scan(&rule.ID, &rule.PackID, &rule.RuleType, &rule.SKUID, &rule.MatchValue, &rule.RequiredQty); err == nil {
					packs[i].Rules = append(packs[i].Rules, rule)
				}
			}
			rRows.Close()
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{"packs": packs})
}

func (h *Handler) CreatePack(w http.ResponseWriter, r *http.Request) {
	var in models.SavePackInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || len(in.Rules) == 0 {
		writeError(w, http.StatusBadRequest, "pack_code, name y al menos una regla requeridos")
		return
	}

	tx, err := h.pool.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer tx.Rollback(r.Context())

	packID := uuid.New()
	_, err = tx.Exec(r.Context(),
		`INSERT INTO packs (id, pack_code, name, description, sale_price_clp) VALUES ($1, $2, $3, $4, $5)`,
		packID, in.PackCode, in.Name, in.Description, in.SalePriceCLP,
	)
	if err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}

	for _, rule := range in.Rules {
		_, err = tx.Exec(r.Context(),
			`INSERT INTO pack_rules (pack_id, rule_type, sku_id, match_value, required_qty)
			 VALUES ($1, $2, $3, $4, $5)`,
			packID, rule.RuleType, rule.SKUID, rule.MatchValue, rule.RequiredQty,
		)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}

	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"id": packID})
}

func (h *Handler) UpdatePack(w http.ResponseWriter, r *http.Request) {
	packID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "id inválido")
		return
	}
	var in models.SavePackInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "payload inválido")
		return
	}

	tx, err := h.pool.Begin(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer tx.Rollback(r.Context())

	cmd, err := tx.Exec(r.Context(), `
		UPDATE packs SET
			name = COALESCE(NULLIF(TRIM($2), ''), name),
			description = COALESCE($3, description),
			sale_price_clp = CASE WHEN $4 > 0 THEN $4 ELSE sale_price_clp END,
			active = COALESCE($5, active),
			updated_at = NOW()
		WHERE id = $1`,
		packID, in.Name, in.Description, in.SalePriceCLP, in.Active,
	)
	if err != nil || cmd.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "pack no encontrado")
		return
	}

	if len(in.Rules) > 0 {
		if _, err := tx.Exec(r.Context(), `DELETE FROM pack_rules WHERE pack_id = $1`, packID); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		for _, rule := range in.Rules {
			if _, err := tx.Exec(r.Context(),
				`INSERT INTO pack_rules (pack_id, rule_type, sku_id, match_value, required_qty)
				 VALUES ($1, $2, $3, $4, $5)`,
				packID, rule.RuleType, rule.SKUID, rule.MatchValue, rule.RequiredQty,
			); err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
		}
	}

	if err := tx.Commit(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) DeletePack(w http.ResponseWriter, r *http.Request) {
	packID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "id inválido")
		return
	}
	cmd, err := h.pool.Exec(r.Context(), `UPDATE packs SET active = FALSE, updated_at = NOW() WHERE id = $1`, packID)
	if err != nil || cmd.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "pack no encontrado")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

func (h *Handler) ListOrders(w http.ResponseWriter, r *http.Request) {
	rows, err := h.pool.Query(r.Context(), `
		SELECT id, order_number, channel, customer_name, customer_phone,
		       shipping_region, shipping_address, status, total_clp, payment_proof_ref,
		       notes, reserved_until, paid_at, dispatched_at, created_at
		FROM orders
		ORDER BY created_at DESC
		LIMIT 100`)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer rows.Close()

	orders := make([]models.Order, 0)
	for rows.Next() {
		var o models.Order
		if err := rows.Scan(
			&o.ID, &o.OrderNumber, &o.Channel, &o.CustomerName, &o.CustomerPhone,
			&o.ShippingRegion, &o.ShippingAddress, &o.Status, &o.TotalCLP, &o.PaymentProofRef,
			&o.Notes, &o.ReservedUntil, &o.PaidAt, &o.DispatchedAt, &o.CreatedAt,
		); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		orders = append(orders, o)
	}
	writeJSON(w, http.StatusOK, map[string]any{"orders": orders})
}

func (h *Handler) CreateOrder(w http.ResponseWriter, r *http.Request) {
	var in models.CreateOrderInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "payload inválido")
		return
	}
	order, err := h.svc.CreateOrderReservation(r.Context(), in)
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, service.ErrInsufficientStock) || errors.Is(err, service.ErrInvalidPackRule) {
			status = http.StatusConflict
		}
		writeError(w, status, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, order)
}

func (h *Handler) ConfirmOrderPayment(w http.ResponseWriter, r *http.Request) {
	orderID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "id inválido")
		return
	}
	var req struct {
		PaymentProofRef string `json:"payment_proof_ref"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)

	if err := h.svc.ConfirmOrderPayment(r.Context(), orderID, req.PaymentProofRef); err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "pagado"})
}

func (h *Handler) DispatchOrder(w http.ResponseWriter, r *http.Request) {
	orderID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "id inválido")
		return
	}
	cmd, err := h.pool.Exec(r.Context(),
		`UPDATE orders SET status = 'despachado', dispatched_at = NOW(), updated_at = NOW()
		 WHERE id = $1 AND status = 'pagado'`,
		orderID,
	)
	if err != nil || cmd.RowsAffected() == 0 {
		writeError(w, http.StatusConflict, "solo pedidos pagados pueden despacharse")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "despachado"})
}

func (h *Handler) CancelOrder(w http.ResponseWriter, r *http.Request) {
	orderID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "id inválido")
		return
	}
	if err := h.svc.CancelOrder(r.Context(), orderID); err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "cancelado"})
}

func (h *Handler) ListFeriaSessions(w http.ResponseWriter, r *http.Request) {
	rows, err := h.pool.Query(r.Context(), `
		SELECT id, location, session_date::text, status, estimated_revenue_clp, notes, opened_at, closed_at
		FROM feria_sessions
		ORDER BY opened_at DESC
		LIMIT 50`)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer rows.Close()

	sessions := make([]models.FeriaSession, 0)
	for rows.Next() {
		var s models.FeriaSession
		if err := rows.Scan(&s.ID, &s.Location, &s.SessionDate, &s.Status, &s.EstimatedRevenueCLP, &s.Notes, &s.OpenedAt, &s.ClosedAt); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		sessions = append(sessions, s)
	}
	writeJSON(w, http.StatusOK, map[string]any{"sessions": sessions})
}

func (h *Handler) OpenFeria(w http.ResponseWriter, r *http.Request) {
	var in models.OpenFeriaInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "payload inválido")
		return
	}
	claims := auth.UserFromContext(r.Context())
	session, err := h.svc.OpenFeriaSession(r.Context(), claims.UserID, in)
	if err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, session)
}

func (h *Handler) CloseFeria(w http.ResponseWriter, r *http.Request) {
	sessionID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "id inválido")
		return
	}
	var in models.CloseFeriaInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "payload inválido")
		return
	}
	claims := auth.UserFromContext(r.Context())
	revenue, err := h.svc.CloseFeriaSession(r.Context(), sessionID, claims.UserID, in)
	if err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status":                "cerrada",
		"estimated_revenue_clp": revenue,
	})
}

func (h *Handler) GetSettings(w http.ResponseWriter, r *http.Request) {
	settings, err := h.svc.GetSystemSettings(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"settings": settings})
}

func (h *Handler) UpdateSettings(w http.ResponseWriter, r *http.Request) {
	var in models.SystemSettings
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "payload inválido")
		return
	}
	updated, err := h.svc.UpdateSystemSettings(r.Context(), in)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"settings": updated})
}

func (h *Handler) GetDashboardMetrics(w http.ResponseWriter, r *http.Request) {
	now := time.Now()
	from := now.AddDate(0, 0, -30)
	to := now

	if qFrom := r.URL.Query().Get("from"); qFrom != "" {
		if parsed, err := time.Parse("2006-01-02", qFrom); err == nil {
			from = parsed
		}
	}
	if qTo := r.URL.Query().Get("to"); qTo != "" {
		if parsed, err := time.Parse("2006-01-02", qTo); err == nil {
			to = parsed.Add(24*time.Hour - time.Second)
		}
	}

	metrics, err := h.svc.GetDashboardMetrics(r.Context(), from, to)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, metrics)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
