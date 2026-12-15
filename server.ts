import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import {
  invalidateAuthCache,
  requireAdmin,
  requireAuth,
  requireBotOrAuth,
  type AuthenticatedRequest,
} from './server/auth.ts';
import {
  adjustSKUStock,
  archiveSKU,
  attachOrderPaymentProof,
  cancelOrder,
  closeFeriaSession,
  confirmOrderPayment,
  createOrder,
  createPOSSale,
  createPack,
  createSKU,
  deletePack,
  dispatchOrder,
  DomainError,
  getBootstrapData,
  getDashboardMetrics,
  getSettings,
  importSKUsBulk,
  listActiveSKUs,
  listFeriaSessions,
  listMovements,
  listOrders,
  listPOSSales,
  listPackViews,
  openFeriaSession,
  releaseExpiredReservations,
  resetDemoDataForProduction,
  updateOrderPicking,
  updatePack,
  updateSettings,
  updateSKU,
  voidPOSSale,
  type BulkSKUImportMode,
  type BulkSKUImportRow,
  type CreatePOSSaleInput,
  type PackRuleInput,
} from './server/repository.ts';
import type { OrderChannel, PackRecord, SKURecord, SystemSettings } from './server/types.ts';
import {
  listAuthorizedTeam,
  removeAuthorizedMember,
  upsertAuthorizedMember,
} from './src/db/users.ts';
import {
  checkErrorLogRateLimit,
  clearCriticalErrorLogs,
  listCriticalErrorLogs,
  recordCriticalError,
  type CreateCriticalErrorInput,
} from './server/errorLogger.ts';
import { adminAuth } from './src/lib/firebase-admin.ts';
import { getBotTokenStatus, revokeBotToken, rotateBotToken } from './server/botToken.ts';

dotenv.config();

const GO_FILE_ALLOWLIST: Record<string, string> = {
  'migrations/001_init.sql': 'go-backend/migrations/001_init.sql',
  'internal/models/models.go': 'go-backend/internal/models/models.go',
  'internal/service/inventory_service.go': 'go-backend/internal/service/inventory_service.go',
  'internal/handler/handlers.go': 'go-backend/internal/handler/handlers.go',
  'cmd/api/main.go': 'go-backend/cmd/api/main.go',
  Dockerfile: 'go-backend/Dockerfile',
  'docker-compose.yml': 'go-backend/docker-compose.yml',
  'README.md': 'go-backend/README.md',
};

let lastExpirationSweepMs = 0;
let inFlightExpirationSweep: Promise<void> | null = null;
async function sweepExpiredIfDue() {
  const now = Date.now();
  if (now - lastExpirationSweepMs <= 30_000) return;
  if (!inFlightExpirationSweep) {
    inFlightExpirationSweep = releaseExpiredReservations()
      .then(() => undefined)
      .finally(() => {
        lastExpirationSweepMs = Date.now();
        inFlightExpirationSweep = null;
      });
  }
  await inFlightExpirationSweep;
}

function sendRouteError(res: express.Response, err: unknown, fallbackMessage: string) {
  if (err instanceof DomainError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  console.error(fallbackMessage, err);
  res.status(500).json({ error: fallbackMessage });
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/healthz', (_req, res) => {
    res.json({ status: 'ok', service: 'melivilu-inventory-api' });
  });

  // --- Sesión y Equipo (Firebase Auth + Cloud SQL) ---
  app.get('/api/auth/me', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const settings = await getSettings();
      res.json({ user: req.user, sessionDurationHours: settings.sessionDurationHours });
    } catch (err) {
      sendRouteError(res, err, 'Error cargando sesión');
    }
  });

  app.get('/api/v1/bootstrap', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      await sweepExpiredIfDue();
      const data = await getBootstrapData();
      res.json({ user: req.user, ...data });
    } catch (err) {
      sendRouteError(res, err, 'Error cargando bodega');
    }
  });

  app.get('/api/v1/team', requireAuth, requireAdmin, async (_req, res) => {
    try {
      const members = await listAuthorizedTeam();
      res.json({ members });
    } catch (err) {
      sendRouteError(res, err, 'Error cargando equipo');
    }
  });

  app.post('/api/v1/team', requireAuth, requireAdmin, async (req, res) => {
    try {
      const { email, fullName, role, active } = req.body as {
        email?: string;
        fullName?: string;
        role?: 'admin' | 'operador';
        active?: boolean;
      };
      if (!email?.trim()) {
        res.status(400).json({ error: 'El correo Google es obligatorio.' });
        return;
      }
      const member = await upsertAuthorizedMember({
        email,
        fullName: fullName || '',
        role: role === 'admin' ? 'admin' : 'operador',
        active: typeof active === 'boolean' ? active : true,
      });
      invalidateAuthCache(email);
      res.status(201).json({ member });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error guardando miembro';
      res.status(400).json({ error: msg });
    }
  });

  app.delete('/api/v1/team/:email', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const targetEmail = decodeURIComponent(req.params.email);
      await removeAuthorizedMember(targetEmail, req.user?.email || '');
      invalidateAuthCache(targetEmail);
      res.json({ deleted: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error revocando acceso';
      res.status(400).json({ error: msg });
    }
  });

  // --- Configuración / Parámetros Editables ---
  app.get('/api/v1/settings', requireAuth, async (_req, res) => {
    try {
      const settings = await getSettings();
      res.json({ settings });
    } catch (err) {
      sendRouteError(res, err, 'Error cargando configuración');
    }
  });

  app.patch('/api/v1/settings', requireAuth, async (req, res) => {
    try {
      const settings = await updateSettings(req.body as Partial<SystemSettings>);
      res.json({ settings });
    } catch (err) {
      sendRouteError(res, err, 'Error guardando parámetros');
    }
  });

  app.post('/api/v1/admin/reset-production', requireAuth, requireAdmin, async (req, res) => {
    try {
      const { mode, zeroStock } = req.body as {
        mode?: 'clear_activity' | 'wipe_all';
        zeroStock?: boolean;
      };
      const cleanMode = mode === 'wipe_all' ? 'wipe_all' : 'clear_activity';
      await resetDemoDataForProduction(cleanMode, Boolean(zeroStock));
      res.json({ ok: true });
    } catch (err) {
      sendRouteError(res, err, 'Error reiniciando bodega');
    }
  });

  // --- Token de Acceso para Bot WhatsApp (Solo Admin) ---
  app.get('/api/v1/bot-token', requireAuth, requireAdmin, async (_req, res) => {
    try {
      const status = await getBotTokenStatus();
      res.json(status);
    } catch (err) {
      sendRouteError(res, err, 'Error consultando estado del token del bot');
    }
  });

  app.post('/api/v1/bot-token/rotate', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await rotateBotToken(req.user?.email || '');
      res.status(201).json(result);
    } catch (err) {
      sendRouteError(res, err, 'No se pudo generar el token del bot');
    }
  });

  app.delete('/api/v1/bot-token', requireAuth, requireAdmin, async (_req, res) => {
    try {
      await revokeBotToken();
      res.json({ revoked: true });
    } catch (err) {
      sendRouteError(res, err, 'No se pudo revocar el token del bot');
    }
  });

  // --- Registro de Eventos Críticos (Auth, Red y Runtime) ---
  app.post('/api/v1/error-logs', async (req, res) => {
    try {
      if (req.headers['x-requested-with'] !== 'MeliviluPWA') {
        res.status(403).json({ error: 'Encabezado de origen requerido.' });
        return;
      }
      if (!checkErrorLogRateLimit(req.ip || '')) {
        res.status(429).json({ error: 'Demasiados eventos registrados. Espera un minuto.' });
        return;
      }

      let verifiedEmail: string | null = null;
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.slice(7).trim();
        if (token) {
          try {
            const decoded = await adminAuth.verifyIdToken(token);
            verifiedEmail = decoded.email || decoded.uid || null;
          } catch {
            // Token expired/invalid errors are themselves valid diagnostic events
          }
        }
      }

      const payload = (req.body || {}) as CreateCriticalErrorInput;
      const rawMsg = typeof payload.message === 'string' ? payload.message.toLowerCase() : '';
      const rawStack = typeof payload.stackTrace === 'string' ? payload.stackTrace : '';
      if (
        rawMsg.includes('websocket closed without opened') ||
        rawStack.includes('@vite/client')
      ) {
        res.status(202).json({ logged: false, ignored: true });
        return;
      }

      const entry = await recordCriticalError(
        payload,
        {
          headerUserAgent:
            typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '',
          verifiedEmail,
        }
      );
      res.status(201).json({ logged: true, id: entry.id });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error registrando evento crítico';
      res.status(400).json({ error: msg });
    }
  });

  app.get('/api/v1/error-logs', requireAuth, requireAdmin, async (req, res) => {
    try {
      const category = typeof req.query.category === 'string' ? req.query.category : undefined;
      const limit = Number(req.query.limit) || 100;
      const logs = await listCriticalErrorLogs({ category, limit });
      res.json({ logs });
    } catch (err) {
      sendRouteError(res, err, 'Error consultando registro de eventos críticos');
    }
  });

  app.delete('/api/v1/error-logs', requireAuth, requireAdmin, async (_req, res) => {
    try {
      await clearCriticalErrorLogs();
      res.json({ cleared: true });
    } catch (err) {
      sendRouteError(res, err, 'Error limpiando registro de eventos críticos');
    }
  });

  // --- Dashboard de Capitales y Rendimiento por Canal ---
  app.get('/api/v1/dashboard/metrics', requireAuth, async (req, res) => {
    try {
      const range = typeof req.query.range === 'string' ? req.query.range : 'month';
      const from = typeof req.query.from === 'string' ? req.query.from : '';
      const to = typeof req.query.to === 'string' ? req.query.to : '';
      const metrics = await getDashboardMetrics({ range, from, to });
      res.json(metrics);
    } catch (err) {
      sendRouteError(res, err, 'Error calculando métricas');
    }
  });

  // --- SKUs, Inventario y Kardex ---
  app.get('/api/skus', requireAuth, async (_req, res) => {
    try {
      await sweepExpiredIfDue();
      const skus = await listActiveSKUs();
      res.json({ skus });
    } catch (err) {
      sendRouteError(res, err, 'Error cargando inventario');
    }
  });

  app.post('/api/skus', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const sku = await createSKU(req.body as Partial<SKURecord>, req.user?.email || '');
      res.status(201).json({ sku });
    } catch (err) {
      sendRouteError(res, err, 'Error creando SKU');
    }
  });

  app.post('/api/skus/import', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as {
        mode?: BulkSKUImportMode;
        rows?: BulkSKUImportRow[];
        fileName?: string;
      };
      const result = await importSKUsBulk(
        {
          mode: body.mode || 'upsert_add',
          rows: Array.isArray(body.rows) ? body.rows : [],
          fileName: typeof body.fileName === 'string' ? body.fileName : undefined,
        },
        req.user?.email || ''
      );
      res.status(201).json(result);
    } catch (err) {
      sendRouteError(res, err, 'Error importando inventario desde Excel');
    }
  });

  app.patch('/api/skus/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const sku = await updateSKU(req.params.id, req.body as Partial<SKURecord>, req.user?.email || '');
      res.json({ sku });
    } catch (err) {
      sendRouteError(res, err, 'Error actualizando SKU');
    }
  });

  app.delete('/api/skus/:id', requireAuth, async (req, res) => {
    try {
      const force = req.query.force === 'true';
      await archiveSKU(req.params.id, force);
      res.json({ deleted: true });
    } catch (err) {
      sendRouteError(res, err, 'Error eliminando SKU');
    }
  });

  app.post('/api/skus/:id/adjust', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { delta, reason } = req.body as { delta?: number; reason?: string };
      const sku = await adjustSKUStock(req.params.id, Number(delta), reason || '', req.user?.email || '');
      res.json({ sku });
    } catch (err) {
      sendRouteError(res, err, 'Error ajustando stock');
    }
  });

  app.get('/api/v1/movements', requireAuth, async (req, res) => {
    try {
      const limit = Number(req.query.limit) || 150;
      const movements = await listMovements(limit);
      res.json({ movements });
    } catch (err) {
      sendRouteError(res, err, 'Error cargando Kardex');
    }
  });

  // --- Packs (Reglas unificadas: SKU/Sabor exacto + Marca/Categoría elegible) ---
  app.get('/api/packs', requireAuth, async (req, res) => {
    try {
      await sweepExpiredIfDue();
      const includeInactive = req.query.includeInactive === 'true';
      const packs = await listPackViews(includeInactive);
      res.json({ packs });
    } catch (err) {
      sendRouteError(res, err, 'Error cargando packs');
    }
  });

  app.post('/api/packs', requireAuth, async (req, res) => {
    try {
      const pack = await createPack(
        req.body as {
          packCode?: string;
          name?: string;
          description?: string;
          salePriceCLP?: number;
          active?: boolean;
          rules?: PackRuleInput[];
        }
      );
      res.status(201).json({ pack });
    } catch (err) {
      sendRouteError(res, err, 'Error creando pack');
    }
  });

  app.patch('/api/packs/:id', requireAuth, async (req, res) => {
    try {
      const pack = await updatePack(
        req.params.id,
        req.body as {
          name?: string;
          description?: string;
          salePriceCLP?: number;
          active?: boolean;
          rules?: PackRuleInput[];
        }
      );
      res.json({ pack });
    } catch (err) {
      sendRouteError(res, err, 'Error actualizando pack');
    }
  });

  app.delete('/api/packs/:id', requireAuth, async (req, res) => {
    try {
      await deletePack(req.params.id);
      res.json({ deleted: true });
    } catch (err) {
      sendRouteError(res, err, 'Error eliminando pack');
    }
  });

  // --- Pedidos Online & Endpoint v1 de Reservas ---
  app.get('/api/orders', requireAuth, async (_req, res) => {
    try {
      const orders = await listOrders();
      res.json({ orders });
    } catch (err) {
      sendRouteError(res, err, 'Error cargando pedidos');
    }
  });

  app.post('/api/orders', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const order = await createOrder(req.body, req.user?.email || '');
      res.status(201).json({ order });
    } catch (err) {
      sendRouteError(res, err, 'No se pudo reservar el pedido');
    }
  });

  app.post('/api/v1/orders/reserve', requireBotOrAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const order = await createOrder(req.body, req.user?.email || 'bot@melivilu.cl');
      res.status(201).json({ order });
    } catch (err) {
      sendRouteError(res, err, 'No se pudo reservar el pedido');
    }
  });

  app.patch('/api/orders/:id/picking', requireAuth, async (req, res) => {
    try {
      const { pickedLines } = req.body as { pickedLines?: Record<string, boolean> };
      const order = await updateOrderPicking(req.params.id, pickedLines || {});
      res.json({ order });
    } catch (err) {
      sendRouteError(res, err, 'Error guardando hoja de armado');
    }
  });

  app.post('/api/orders/:id/confirm-payment', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { paymentProofRef } = req.body as { paymentProofRef?: string };
      const order = await confirmOrderPayment(req.params.id, paymentProofRef, req.user?.email || '');
      res.json({ order });
    } catch (err) {
      sendRouteError(res, err, 'Error confirmando pago');
    }
  });

  app.post('/api/orders/:id/dispatch', requireAuth, async (req, res) => {
    try {
      const { notes } = req.body as { notes?: string };
      const order = await dispatchOrder(req.params.id, notes);
      res.json({ order });
    } catch (err) {
      sendRouteError(res, err, 'Error despachando pedido');
    }
  });

  app.post('/api/orders/:id/cancel', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const order = await cancelOrder(req.params.id, req.user?.email || '');
      res.json({ order });
    } catch (err) {
      sendRouteError(res, err, 'Error cancelando pedido');
    }
  });

  // --- Feria Libre ---
  app.get('/api/feria/sessions', requireAuth, async (_req, res) => {
    try {
      const sessions = await listFeriaSessions();
      res.json({ sessions });
    } catch (err) {
      sendRouteError(res, err, 'Error cargando jornadas de feria');
    }
  });

  app.post('/api/feria/open', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { location, notes, items } = req.body as {
        location?: string;
        notes?: string;
        items?: Array<{ skuId: string; loadedQty: number }>;
      };
      const session = await openFeriaSession({
        location,
        notes,
        items,
        openedBy: req.user?.fullName || 'Operadora',
        actorEmail: req.user?.email || '',
      });
      res.status(201).json({ session });
    } catch (err) {
      sendRouteError(res, err, 'Error abriendo jornada de feria');
    }
  });

  app.post('/api/feria/:id/close', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { notes, items } = req.body as {
        notes?: string;
        items?: Array<{ skuId: string; leftoverQty: number }>;
      };
      const session = await closeFeriaSession({
        sessionId: req.params.id,
        notes,
        items: items || [],
        closedBy: req.user?.fullName || 'Operadora',
        actorEmail: req.user?.email || '',
      });
      res.json({ session });
    } catch (err) {
      sendRouteError(res, err, 'Error cerrando jornada de feria');
    }
  });

  // --- Punto de Venta (POS tipo Bsale) ---
  app.get('/api/pos/sales', requireAuth, async (req, res) => {
    try {
      const limit = Number(req.query.limit) || 100;
      const sales = await listPOSSales(limit);
      res.json({ sales });
    } catch (err) {
      sendRouteError(res, err, 'Error cargando ventas POS');
    }
  });

  app.post('/api/pos/sales', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const actorRole = req.user?.role === 'admin' ? 'admin' : 'operador';
      const sale = await createPOSSale(
        req.body as CreatePOSSaleInput,
        req.user?.email || '',
        actorRole
      );
      res.status(201).json({ sale });
    } catch (err) {
      sendRouteError(res, err, 'No se pudo procesar la venta en el punto de venta');
    }
  });

  app.post('/api/pos/sales/:id/void', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const sale = await voidPOSSale(req.params.id, req.user?.email || '');
      res.json({ sale });
    } catch (err) {
      sendRouteError(res, err, 'No se pudo anular la venta POS');
    }
  });

  // --- Endpoints Bot WhatsApp con IA (listos para conectar API del bot luego) ---
  app.get('/api/bot/catalog', requireBotOrAuth, async (_req, res) => {
    try {
      await sweepExpiredIfDue();
      const [allSkus, allPacks, settings] = await Promise.all([
        listActiveSKUs(),
        listPackViews(false),
        getSettings(),
      ]);

      const skus = allSkus
        .filter((s) => s.stockDisponible > 0)
        .map((s) => ({
          id: s.id,
          skuCode: s.skuCode,
          brand: s.brand,
          name: s.name,
          flavor: s.flavor,
          weightGrams: s.weightGrams,
          category: s.category,
          salePriceCLP: s.salePriceCLP,
          expiresAt: s.expiresAt,
          stockDisponible: s.stockDisponible,
        }));

      const packs = allPacks
        .filter((p) => p.packsDisponibles > 0)
        .map((p) => ({
          id: p.id,
          packCode: p.packCode,
          name: p.name,
          description: p.description,
          salePriceCLP: p.salePriceCLP,
          packsDisponibles: p.packsDisponibles,
          rules: p.resolvedRules.map((r) => ({
            id: r.id,
            ruleType: r.ruleType,
            skuId: r.skuId,
            label: r.label,
            matchValue: r.matchValue,
            matchValues: r.matchValues,
            allowedSkuIds: r.allowedSkuIds,
            eligibleSkuIds: r.matchingSkus.map((m) => m.skuId),
            requiredQty: r.requiredQty,
          })),
        }));

      res.json({
        currency: 'CLP',
        storeName: 'La Bodeguita de la Melivilu',
        reserveExpirationMinutes: settings.reserveExpirationMinutes ?? 30,
        defaultShippingCostCLP: settings.defaultShippingCostCLP ?? 4990,
        generatedAt: new Date().toISOString(),
        skus,
        packs,
      });
    } catch (err) {
      sendRouteError(res, err, 'Error consultando catálogo');
    }
  });

  app.post('/api/bot/reserve', requireBotOrAuth, async (req, res) => {
    try {
      const payload = {
        ...req.body,
        channel: (req.body?.channel as OrderChannel) || 'whatsapp_bot',
      };
      const order = await createOrder(payload, 'bot@melivilu.cl');
      res.status(201).json({
        orderId: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        totalCLP: order.totalCLP,
        reservedUntil: order.reservedUntil,
        items: order.items,
      });
    } catch (err) {
      sendRouteError(res, err, 'Stock insuficiente');
    }
  });

  app.post('/api/bot/orders/:id/payment-proof', requireBotOrAuth, async (req, res) => {
    try {
      const { paymentProofRef, note } = req.body as { paymentProofRef?: string; note?: string };
      const order = await attachOrderPaymentProof(req.params.id, paymentProofRef || '', note);
      res.json({
        orderId: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        paymentProofRef: order.paymentProofRef,
        message: 'Comprobante registrado para revisión rápida del operador.',
      });
    } catch (err) {
      sendRouteError(res, err, 'Error registrando comprobante');
    }
  });

  // --- Inspector de Código Go & SQL ---
  app.get('/api/architecture/files', requireAuth, async (req, res) => {
    try {
      const requested = typeof req.query.file === 'string' ? req.query.file : '';
      if (!requested) {
        res.json({ files: Object.keys(GO_FILE_ALLOWLIST) });
        return;
      }
      const relPath = GO_FILE_ALLOWLIST[requested];
      if (!relPath) {
        res.status(404).json({ error: 'Archivo no disponible' });
        return;
      }
      const baseDir = path.resolve(process.cwd(), 'go-backend');
      const resolved = path.resolve(process.cwd(), relPath);
      if (!resolved.startsWith(baseDir + path.sep)) {
        res.status(403).json({ error: 'Ruta fuera de alcance' });
        return;
      }
      const content = await fs.promises.readFile(resolved, 'utf8');
      res.json({ file: requested, content });
    } catch (err) {
      sendRouteError(res, err, 'No se pudo leer el archivo solicitado');
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`La Bodeguita de la Melivilu corriendo en http://localhost:${PORT}`);
  });
}

startServer();
