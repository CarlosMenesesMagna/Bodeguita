package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/bodegafit/inventory-api/internal/auth"
	"github.com/bodegafit/inventory-api/internal/config"
	"github.com/bodegafit/inventory-api/internal/handler"
	"github.com/bodegafit/inventory-api/internal/service"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5/pgxpool"
)

func main() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("error cargando configuración: %v", err)
	}

	ctx, cancelRoot := context.WithCancel(context.Background())
	defer cancelRoot()

	pool, err := pgxpool.New(ctx, cfg.DatabaseDSN)
	if err != nil {
		log.Fatalf("error conectando a PostgreSQL: %v", err)
	}
	defer pool.Close()

	if err := pool.Ping(ctx); err != nil {
		log.Fatalf("PostgreSQL no responde: %v", err)
	}

	authMgr := auth.NewManager(cfg.JWTSecret, cfg.WhatsAppBotAPIKey, cfg.Env == "production")
	invSvc := service.NewInventoryService(pool)
	h := handler.NewHandler(pool, invSvc, authMgr)

	// Background worker en Go que libera cada 60s las reservas pendiente_pago expiradas
	invSvc.StartExpirationWorker(ctx, 60*time.Second)

	r := chi.NewRouter()
	r.Use(middleware.RequestID)
	r.Use(middleware.RealIP)
	r.Use(middleware.Logger)
	r.Use(middleware.Recoverer)
	r.Use(middleware.Timeout(15 * time.Second))

	r.Get("/healthz", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})

	r.Route("/api", func(api chi.Router) {
		api.Post("/auth/login", h.Login)
		api.Post("/auth/logout", h.Logout)

		// Endpoints v1 para Bot WhatsApp con IA, Dashboard y Configuración
		api.Route("/v1", func(v1 chi.Router) {
			v1.Group(func(bot chi.Router) {
				bot.Use(authMgr.RequireBotOrAuth)
				bot.Get("/skus", h.ListSKUs)
				bot.Get("/packs", h.ListPacks)
				bot.Post("/orders/reserve", h.CreateOrder)
				bot.Post("/orders/{id}/confirm-payment", h.ConfirmOrderPayment)
				bot.Post("/orders/{id}/cancel", h.CancelOrder)
			})
			v1.Group(func(priv chi.Router) {
				priv.Use(authMgr.RequireAuth)
				priv.Get("/dashboard/metrics", h.GetDashboardMetrics)
				priv.Get("/settings", h.GetSettings)
				priv.Patch("/settings", h.UpdateSettings)
				priv.Post("/auth/change-password", h.ChangePassword)
			})
		})

		api.Group(func(bot chi.Router) {
			bot.Use(authMgr.RequireBotOrAuth)
			bot.Get("/bot/catalog", h.ListSKUs)
			bot.Get("/bot/packs", h.ListPacks)
			bot.Post("/bot/reserve", h.CreateOrder)
			bot.Post("/bot/orders/{id}/payment-proof", h.ConfirmOrderPayment)
		})

		api.Group(func(priv chi.Router) {
			priv.Use(authMgr.RequireAuth)
			priv.Get("/skus", h.ListSKUs)
			priv.Post("/skus", h.CreateSKU)
			priv.Patch("/skus/{id}", h.UpdateSKU)
			priv.Delete("/skus/{id}", h.DeleteSKU)
			priv.Post("/skus/{id}/adjust", h.AdjustSKU)
			priv.Get("/packs", h.ListPacks)
			priv.Post("/packs", h.CreatePack)
			priv.Patch("/packs/{id}", h.UpdatePack)
			priv.Delete("/packs/{id}", h.DeletePack)
			priv.Get("/orders", h.ListOrders)
			priv.Post("/orders", h.CreateOrder)
			priv.Post("/orders/{id}/confirm-payment", h.ConfirmOrderPayment)
			priv.Post("/orders/{id}/dispatch", h.DispatchOrder)
			priv.Post("/orders/{id}/cancel", h.CancelOrder)
			priv.Get("/feria/sessions", h.ListFeriaSessions)
			priv.Post("/feria/open", h.OpenFeria)
			priv.Post("/feria/{id}/close", h.CloseFeria)
			priv.Post("/auth/change-password", h.ChangePassword)
		})
	})

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           r,
		ReadHeaderTimeout: 5 * time.Second,
	}

	go func() {
		log.Printf("BodegaFit Go API escuchando en :%s (%s)", cfg.Port, cfg.Env)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("error en servidor HTTP: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	cancelRoot()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
}
