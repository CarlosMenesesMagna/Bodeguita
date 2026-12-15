import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { onIdTokenChanged, signOut, type User as FirebaseUser } from 'firebase/auth';
import {
  AlertTriangle,
  BarChart3,
  Boxes,
  Code2,
  LogOut,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Settings,
  ShoppingBag,
  ShoppingCart,
  Store,
  X,
} from 'lucide-react';
import { AuthScreen } from './components/AuthScreen';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAInstallButton } from './components/PWAInstallButton';

const ArchitectureView = lazy(() =>
  import('./components/ArchitectureView').then((m) => ({ default: m.ArchitectureView }))
);
const DashboardView = lazy(() =>
  import('./components/DashboardView').then((m) => ({ default: m.DashboardView }))
);
const FeriaView = lazy(() =>
  import('./components/FeriaView').then((m) => ({ default: m.FeriaView }))
);
const InventoryView = lazy(() =>
  import('./components/InventoryView').then((m) => ({ default: m.InventoryView }))
);
const OrdersView = lazy(() =>
  import('./components/OrdersView').then((m) => ({ default: m.OrdersView }))
);
const PacksView = lazy(() =>
  import('./components/PacksView').then((m) => ({ default: m.PacksView }))
);
const PosView = lazy(() =>
  import('./components/PosView').then((m) => ({ default: m.PosView }))
);
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView }))
);
import { ApiError, apiRequest, setAuthToken } from './lib/api';
import { installGlobalErrorListeners, reportCriticalError } from './lib/errorLogger';
import { auth } from './lib/firebase';
import type {
  AuthUser,
  DashboardMetrics,
  FeriaSession,
  Order,
  Pack,
  POSSale,
  SKU,
  StockMovement,
  SystemSettings,
} from './types';

type TabKey =
  | 'dashboard'
  | 'pos'
  | 'inventory'
  | 'orders'
  | 'packs'
  | 'feria'
  | 'settings'
  | 'architecture';

interface BootstrapResponse {
  user: AuthUser;
  skus: SKU[];
  packs: Pack[];
  orders: Order[];
  feriaSessions: FeriaSession[];
  posSales?: POSSale[];
  movements: StockMovement[];
  settings: SystemSettings;
  dashboardMetrics: DashboardMetrics;
}

const DEFAULT_SETTINGS: SystemSettings = {
  reserveExpirationMinutes: 30,
  globalMinStockThreshold: 25,
  expirationAlertDays: 30,
  targetMarginPct: 42,
  defaultShippingCostCLP: 4990,
  sessionDurationHours: 12,
};

const NAV_ITEMS: Array<{
  key: TabKey;
  label: string;
  shortLabel: string;
  mobileBottom?: boolean;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { key: 'dashboard', label: 'Capital y Rentabilidad', shortLabel: 'Capital', mobileBottom: true, icon: BarChart3 },
  { key: 'pos', label: 'Venta (POS)', shortLabel: 'Venta', mobileBottom: true, icon: ShoppingCart },
  { key: 'inventory', label: 'Inventario y Kardex', shortLabel: 'Stock', mobileBottom: true, icon: Package },
  { key: 'orders', label: 'Pedidos Online', shortLabel: 'Online', mobileBottom: true, icon: ShoppingBag },
  { key: 'packs', label: 'Packs Armables', shortLabel: 'Packs', mobileBottom: true, icon: Boxes },
  { key: 'feria', label: 'Feria Colina', shortLabel: 'Feria', mobileBottom: true, icon: Store },
  { key: 'settings', label: 'Configuración', shortLabel: 'Config', mobileBottom: false, icon: Settings },
  { key: 'architecture', label: 'Código Go & SQL', shortLabel: 'Go/SQL', mobileBottom: false, icon: Code2 },
];

export default function App() {
  const [authChecked, setAuthChecked] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);

  const [bootProgress, setBootProgress] = useState(20);
  const [bootStage, setBootStage] = useState('Verificando sesión de Google...');
  const [bootError, setBootError] = useState<string | null>(null);
  const [bootElapsedSec, setBootElapsedSec] = useState(0);
  const hasBootstrappedUidRef = useRef<string | null>(null);
  const bootstrappingUidRef = useRef<string | null>(null);

  const [activeTab, setActiveTab] = useState<TabKey>('dashboard');
  const [sidebarHidden, setSidebarHidden] = useState(false);
  const [moduleDrawerOpen, setModuleDrawerOpen] = useState(false);
  const [skus, setSkus] = useState<SKU[]>([]);
  const [packs, setPacks] = useState<Pack[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [feriaSessions, setFeriaSessions] = useState<FeriaSession[]>([]);
  const [posSales, setPosSales] = useState<POSSale[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [settings, setSettings] = useState<SystemSettings>(DEFAULT_SETTINGS);
  const [dashboardMetrics, setDashboardMetrics] = useState<DashboardMetrics | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);

  const applyBootstrapData = useCallback((res: BootstrapResponse) => {
    setSkus(res.skus);
    setPacks(res.packs);
    setOrders(res.orders);
    setFeriaSessions(res.feriaSessions);
    setPosSales(res.posSales || []);
    setMovements(res.movements);
    if (res.settings) {
      setSettings(res.settings);
    }
    if (res.dashboardMetrics) {
      setDashboardMetrics(res.dashboardMetrics);
    }
  }, []);

  const loadAllData = useCallback(async () => {
    setLoadingData(true);
    setDataError(null);
    try {
      const res = await apiRequest<BootstrapResponse>('/api/v1/bootstrap');
      applyBootstrapData(res);
      if (res.user?.uid) {
        hasBootstrappedUidRef.current = res.user.uid;
      }
    } catch (err) {
      setDataError(err instanceof Error ? err.message : 'No se pudieron sincronizar los datos.');
    } finally {
      setLoadingData(false);
    }
  }, [applyBootstrapData]);

  const runBootstrapForFirebaseUser = useCallback(
    async (fbUser: FirebaseUser) => {
      bootstrappingUidRef.current = fbUser.uid;
      setBootError(null);
      setBootElapsedSec(0);
      setBootProgress(45);
      setBootStage('Validando credenciales...');

      try {
        const token = await fbUser.getIdToken();
        setAuthToken(token);
        setBootProgress(72);
        setBootStage('Cargando inventario, pedidos y métricas...');

        const res = await apiRequest<BootstrapResponse>('/api/v1/bootstrap');
        applyBootstrapData(res);
        hasBootstrappedUidRef.current = res.user.uid;

        setBootProgress(100);
        setBootStage('Listo');
        setAuthError(null);
        setBootError(null);
        setUser(res.user);
        setAuthChecked(true);
      } catch (err) {
        const isAuthRejection =
          err instanceof ApiError && (err.status === 401 || err.status === 403);
        const msg = err instanceof Error ? err.message : 'No se pudo conectar con la bodega.';

        if (isAuthRejection) {
          void reportCriticalError({
            category: 'auth',
            source: 'AppBootstrap',
            message: msg,
            error: err,
            errorCode: `BOOTSTRAP_HTTP_${err instanceof ApiError ? err.status : 401}`,
            endpoint: 'GET /api/v1/bootstrap',
            httpStatus: err instanceof ApiError ? err.status : undefined,
            affectedUser: fbUser.email || fbUser.uid,
          });
          setAuthError(msg);
          await signOut(auth).catch(() => undefined);
          window.google?.accounts?.id?.disableAutoSelect?.();
          setAuthToken(null);
          hasBootstrappedUidRef.current = null;
          setUser(null);
          setAuthChecked(true);
        } else {
          void reportCriticalError({
            category: 'network',
            source: 'AppBootstrap',
            message: msg,
            error: err,
            errorCode: 'BOOTSTRAP_FAILED',
            endpoint: 'GET /api/v1/bootstrap',
            httpStatus: err instanceof ApiError ? err.status : undefined,
            affectedUser: fbUser.email || fbUser.uid,
          });
          setBootError(msg);
          setBootStage('No pudimos completar la carga');
        }
      } finally {
        if (bootstrappingUidRef.current === fbUser.uid) {
          bootstrappingUidRef.current = null;
        }
      }
    },
    [applyBootstrapData]
  );

  useEffect(() => {
    installGlobalErrorListeners();
  }, []);

  useEffect(() => {
    if (!moduleDrawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModuleDrawerOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [moduleDrawerOpen]);

  // Elapsed timer while booting so the user knows if the connection is slow vs stalled
  useEffect(() => {
    if (authChecked || bootError) return;
    const interval = window.setInterval(() => {
      setBootElapsedSec((prev) => prev + 1);
      setBootProgress((prev) => (prev < 92 ? Math.min(92, prev + 3) : prev));
    }, 1000);
    return () => window.clearInterval(interval);
  }, [authChecked, bootError]);

  useEffect(() => {
    const unsubscribe = onIdTokenChanged(auth, async (fbUser) => {
      if (!fbUser) {
        setAuthToken(null);
        hasBootstrappedUidRef.current = null;
        setUser(null);
        setBootError(null);
        setBootProgress(100);
        setAuthChecked(true);
        return;
      }

      if (hasBootstrappedUidRef.current === fbUser.uid) {
        // Silent token refresh in background without resetting the UI
        const refreshed = await fbUser.getIdToken().catch(() => null);
        if (refreshed) {
          setAuthToken(refreshed);
        }
        setAuthChecked(true);
        return;
      }

      await runBootstrapForFirebaseUser(fbUser);
    });

    return () => unsubscribe();
  }, [runBootstrapForFirebaseUser]);

  useEffect(() => {
    if (
      user &&
      hasBootstrappedUidRef.current !== user.uid &&
      bootstrappingUidRef.current !== user.uid
    ) {
      void loadAllData();
    }
  }, [user, loadAllData]);

  const handleRetryBoot = async () => {
    const current = auth.currentUser;
    if (!current) {
      setBootError(null);
      setAuthChecked(true);
      return;
    }
    await runBootstrapForFirebaseUser(current);
  };

  const handleLogout = async () => {
    await signOut(auth).catch(() => undefined);
    window.google?.accounts?.id?.disableAutoSelect?.();
    setAuthToken(null);
    hasBootstrappedUidRef.current = null;
    bootstrappingUidRef.current = null;
    setAuthError(null);
    setBootError(null);
    setDataError(null);
    setSkus([]);
    setPacks([]);
    setOrders([]);
    setFeriaSessions([]);
    setPosSales([]);
    setMovements([]);
    setDashboardMetrics(null);
    setActiveTab('dashboard');
    setUser(null);
    setAuthChecked(true);
  };

  if (!authChecked) {
    const isSlow = !bootError && bootElapsedSec >= 5;
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">
                La Bodeguita de la Melivilu
              </p>
              <h1 className="mt-1 font-display text-lg font-bold text-slate-900">
                {bootError ? 'Error al cargar la bodega' : 'Abriendo panel de inventario'}
              </h1>
            </div>
            <span className="font-mono text-xs font-semibold text-slate-500 tabular-nums">
              {bootError ? 'Fallo' : `${bootProgress}%`}
            </span>
          </div>

          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={bootError ? 100 : bootProgress}
            className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-slate-100"
          >
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                bootError
                  ? 'bg-red-600'
                  : isSlow
                    ? 'bg-amber-500'
                    : 'bg-emerald-600'
              }`}
              style={{ width: `${bootError ? 100 : bootProgress}%` }}
            />
          </div>

          <div className="mt-3 flex items-center justify-between text-xs text-slate-600">
            <span className="truncate pr-2">{bootStage}</span>
            {!bootError && (
              <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                {bootElapsedSec}s
              </span>
            )}
          </div>

          {isSlow && (
            <div className="mt-4 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <span>
                La conexión está tardando más de lo habitual ({bootElapsedSec}s). Puedes seguir
                esperando o reintentar.
              </span>
            </div>
          )}

          {bootError && (
            <div
              role="alert"
              className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700"
            >
              {bootError}
            </div>
          )}

          {(bootError || isSlow) && (
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleRetryBoot()}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Reintentar ahora</span>
              </button>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Volver al inicio
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <>
        <AuthScreen
          externalError={authError}
          onAuthenticated={(u) => {
            setAuthError(null);
            setUser(u);
          }}
        />
        <OfflineIndicator />
      </>
    );
  }

  const activeFeria = feriaSessions.find((s) => s.status === 'abierta');
  const pendingOrdersCount = orders.filter(
    (o) => o.status === 'pendiente_pago' || o.status === 'pagado'
  ).length;
  const mobileBottomNav = NAV_ITEMS.filter((item) => item.mobileBottom);
  const isPosFullscreen = activeTab === 'pos';
  const showDesktopSidebar = !isPosFullscreen && !sidebarHidden;

  const selectTab = (key: TabKey) => {
    setActiveTab(key);
    setModuleDrawerOpen(false);
  };

  return (
    <div
      className={`bg-slate-50 text-slate-900 ${
        isPosFullscreen
          ? 'min-h-dvh sm:h-dvh sm:min-h-0 sm:overflow-hidden sm:flex sm:flex-col'
          : 'min-h-screen'
      }`}
    >
      {/* Desktop / Tablet Sidebar (se oculta automáticamente en Venta POS tipo Bsale) */}
      {showDesktopSidebar && (
        <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-slate-200 bg-white md:flex">
          <div className="flex h-16 items-center justify-between gap-2 border-b border-slate-200 px-4">
            <div className="min-w-0">
              <div className="truncate font-display text-sm font-bold leading-tight tracking-tight text-slate-900">
                La Bodeguita de la Melivilu
              </div>
              <div className="text-[11px] font-medium text-emerald-700">
                Online + Feria Colina
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSidebarHidden(true)}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 shrink-0"
              aria-label="Ocultar menú de módulos"
              title="Ocultar menú lateral"
            >
              <PanelLeftClose className="h-4 w-4" />
            </button>
          </div>

          <nav className="flex-1 space-y-1 p-3">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => selectTab(item.key)}
                  className={`flex min-h-[44px] w-full items-center justify-between rounded-lg px-3.5 py-2 text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-emerald-50 text-emerald-800'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <span className="flex items-center gap-2.5 whitespace-nowrap">
                    <Icon className={`h-4 w-4 ${isActive ? 'text-emerald-700' : 'text-slate-400'}`} />
                    <span>{item.label}</span>
                  </span>
                  {item.key === 'orders' && pendingOrdersCount > 0 && (
                    <span className="font-mono text-xs font-semibold text-amber-700 tabular-nums">
                      {pendingOrdersCount}
                    </span>
                  )}
                  {item.key === 'feria' && activeFeria && (
                    <span className="font-mono text-[11px] font-semibold text-emerald-700">
                      Abierta
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="border-t border-slate-200 p-4">
            <div className="truncate text-xs font-semibold text-slate-900">{user.fullName}</div>
            <div className="truncate text-[11px] text-slate-500">
              {user.email} · {user.role === 'admin' ? 'Admin' : 'Operadora'}
            </div>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="mt-3 flex min-h-[44px] w-full items-center gap-2 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <LogOut className="h-3.5 w-3.5 text-slate-500" />
              <span>Cerrar sesión</span>
            </button>
          </div>
        </aside>
      )}

      {/* Menú deslizable de módulos (disponible en Modo POS o cuando el menú lateral está oculto) */}
      {moduleDrawerOpen && (
        <div className="fixed inset-0 z-50 flex">
          <button
            type="button"
            aria-label="Cerrar menú"
            onClick={() => setModuleDrawerOpen(false)}
            className="fixed inset-0 bg-slate-950/45 backdrop-blur-xs"
          />
          <aside className="relative z-10 flex h-full w-72 max-w-[85vw] flex-col border-r border-slate-200 bg-white">
            <div className="flex h-16 items-center justify-between gap-2 border-b border-slate-200 px-4">
              <div className="min-w-0">
                <div className="truncate font-display text-sm font-bold leading-tight text-slate-900">
                  La Bodeguita de la Melivilu
                </div>
                <div className="text-[11px] font-medium text-emerald-700">
                  Módulos de gestión
                </div>
              </div>
              <button
                type="button"
                onClick={() => setModuleDrawerOpen(false)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
                aria-label="Cerrar menú de módulos"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <nav className="flex-1 space-y-1 overflow-y-auto p-3">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => selectTab(item.key)}
                    className={`flex min-h-[44px] w-full items-center justify-between rounded-lg px-3.5 py-2 text-sm font-medium transition-colors ${
                      isActive
                        ? 'bg-emerald-50 text-emerald-800'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 whitespace-nowrap">
                      <Icon className={`h-4 w-4 ${isActive ? 'text-emerald-700' : 'text-slate-400'}`} />
                      <span>{item.label}</span>
                    </span>
                    {item.key === 'orders' && pendingOrdersCount > 0 && (
                      <span className="font-mono text-xs font-semibold text-amber-700 tabular-nums">
                        {pendingOrdersCount}
                      </span>
                    )}
                    {item.key === 'feria' && activeFeria && (
                      <span className="font-mono text-[11px] font-semibold text-emerald-700">
                        Abierta
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            <div className="border-t border-slate-200 p-4">
              <div className="truncate text-xs font-semibold text-slate-900">{user.fullName}</div>
              <div className="truncate text-[11px] text-slate-500">
                {user.email} · {user.role === 'admin' ? 'Admin' : 'Operadora'}
              </div>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="mt-3 flex min-h-[44px] w-full items-center gap-2 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <LogOut className="h-3.5 w-3.5 text-slate-500" />
                <span>Cerrar sesión</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div
        className={`${
          isPosFullscreen
            ? 'pb-20 sm:pb-0 sm:flex-1 sm:min-h-0 sm:flex sm:flex-col sm:overflow-hidden'
            : 'pb-16 md:pb-8'
        } ${showDesktopSidebar ? 'md:pl-60' : 'md:pl-0'}`}
      >
        {/* Header general solo fuera del POS (en POS se unifica en una sola barra superior) */}
        {!isPosFullscreen && (
        <header
          className="sticky top-0 z-20 shrink-0 flex h-14 sm:h-16 items-center justify-between gap-2 border-b border-slate-200 bg-white/95 px-3 backdrop-blur-xs sm:px-6"
        >
          <div className="flex items-center gap-2 min-w-0">
            {sidebarHidden && (
              <button
                type="button"
                onClick={() => setSidebarHidden(false)}
                className="hidden md:inline-flex h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                aria-label="Mostrar menú de módulos"
              >
                <PanelLeftOpen className="h-4 w-4 text-slate-600" />
                <span>Módulos</span>
              </button>
            )}
            <span className="font-display text-sm font-bold tracking-tight text-slate-900 md:hidden truncate">
              Melivilu
            </span>
            <span className="hidden text-sm font-semibold text-slate-800 md:inline truncate">
              {NAV_ITEMS.find((i) => i.key === activeTab)?.label}
            </span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => selectTab('pos')}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 whitespace-nowrap shrink-0 sm:px-3.5"
            >
              <ShoppingCart className="h-3.5 w-3.5 shrink-0" />
              <span>Venta</span>
            </button>
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => selectTab('settings')}
              className={`inline-flex h-10 w-10 items-center justify-center rounded-lg border md:hidden shrink-0 ${
                activeTab === 'settings'
                  ? 'border-emerald-600 bg-emerald-50 text-emerald-700'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
              aria-label="Configuración"
            >
              <Settings className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => selectTab('architecture')}
              className={`inline-flex h-10 w-10 items-center justify-center rounded-lg border md:hidden shrink-0 ${
                activeTab === 'architecture'
                  ? 'border-emerald-600 bg-emerald-50 text-emerald-700'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
              aria-label="Código Go y SQL"
            >
              <Code2 className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => void loadAllData()}
              disabled={loadingData}
              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 sm:px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              aria-label="Actualizar datos"
            >
              <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${loadingData ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">{loadingData ? 'Cargando...' : 'Actualizar'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 md:hidden shrink-0"
              aria-label="Cerrar sesión"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>

          {loadingData && (
            <div
              role="progressbar"
              aria-label="Sincronizando datos"
              className="absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-emerald-100"
            >
              <div className="h-full w-1/2 animate-pulse rounded-full bg-emerald-600" />
            </div>
          )}
        </header>
        )}

        <main
          className={`mx-auto w-full ${
            isPosFullscreen
              ? 'max-w-[1680px] p-2 sm:p-2.5 sm:flex-1 sm:min-h-0 sm:flex sm:flex-col sm:overflow-hidden'
              : 'max-w-7xl p-4 sm:p-6'
          }`}
        >
          {dataError && (
            <div className="mb-2 sm:mb-3 shrink-0 flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">
              <span>{dataError}</span>
              <button
                type="button"
                onClick={() => void loadAllData()}
                className="min-h-[36px] rounded-md border border-red-200 bg-white px-3 font-semibold text-red-700"
              >
                Reintentar
              </button>
            </div>
          )}

          <Suspense
            fallback={
              <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
                Cargando módulo...
              </div>
            }
          >
            {activeTab === 'dashboard' && (
              <DashboardView
                settings={settings}
                initialMetrics={dashboardMetrics}
                orders={orders}
                feriaSessions={feriaSessions}
                posSales={posSales}
                onNavigate={(t) => selectTab(t)}
              />
            )}
            {activeTab === 'pos' && (
              <PosView
                skus={skus}
                packs={packs}
                posSales={posSales}
                userRole={user.role}
                loadingData={loadingData}
                onOpenModules={() => setModuleDrawerOpen(true)}
                onRefresh={loadAllData}
              />
            )}
            {activeTab === 'inventory' && (
              <InventoryView
                skus={skus}
                movements={movements}
                settings={settings}
                userRole={user.role}
                onOpenPos={() => selectTab('pos')}
                onRefresh={loadAllData}
              />
            )}
            {activeTab === 'orders' && (
              <OrdersView
                orders={orders}
                skus={skus}
                packs={packs}
                settings={settings}
                onRefresh={loadAllData}
              />
            )}
            {activeTab === 'packs' && (
              <PacksView packs={packs} skus={skus} onRefresh={loadAllData} />
            )}
            {activeTab === 'feria' && (
              <FeriaView skus={skus} sessions={feriaSessions} onRefresh={loadAllData} />
            )}
            {activeTab === 'settings' && (
              <SettingsView
                user={user}
                settings={settings}
                skus={skus}
                onRefresh={loadAllData}
              />
            )}
            {activeTab === 'architecture' && <ArchitectureView />}
          </Suspense>
        </main>
      </div>

      {/* Mobile Bottom Tab Bar (se oculta en Modo Venta POS para liberar espacio al cobro) */}
      {!isPosFullscreen && (
        <nav
          aria-label="Navegación principal móvil"
          className="fixed bottom-0 left-0 right-0 z-30 grid h-14 grid-cols-6 border-t border-slate-200 bg-white/95 backdrop-blur-xs md:hidden"
        >
          {mobileBottomNav.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => selectTab(item.key)}
                className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
                  isActive ? 'text-emerald-700' : 'text-slate-500'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span className="truncate max-w-full px-1">{item.shortLabel}</span>
              </button>
            );
          })}
        </nav>
      )}

      <OfflineIndicator />
    </div>
  );
}
