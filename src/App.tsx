import React, { useCallback, useEffect, useState } from 'react';
import { onIdTokenChanged, signOut } from 'firebase/auth';
import {
  BarChart3,
  Boxes,
  Code2,
  LogOut,
  Package,
  RefreshCw,
  Settings,
  ShoppingBag,
  Store,
} from 'lucide-react';
import { ArchitectureView } from './components/ArchitectureView';
import { AuthScreen } from './components/AuthScreen';
import { DashboardView } from './components/DashboardView';
import { FeriaView } from './components/FeriaView';
import { InventoryView } from './components/InventoryView';
import { OfflineIndicator } from './components/OfflineIndicator';
import { OrdersView } from './components/OrdersView';
import { PacksView } from './components/PacksView';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SettingsView } from './components/SettingsView';
import { apiRequest, setAuthToken } from './lib/api';
import { auth } from './lib/firebase';
import type {
  AuthUser,
  FeriaSession,
  Order,
  Pack,
  SKU,
  StockMovement,
  SystemSettings,
} from './types';

type TabKey = 'dashboard' | 'inventory' | 'orders' | 'packs' | 'feria' | 'settings' | 'architecture';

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

  const [activeTab, setActiveTab] = useState<TabKey>('dashboard');
  const [skus, setSkus] = useState<SKU[]>([]);
  const [packs, setPacks] = useState<Pack[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [feriaSessions, setFeriaSessions] = useState<FeriaSession[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [settings, setSettings] = useState<SystemSettings>(DEFAULT_SETTINGS);
  const [loadingData, setLoadingData] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);

  const loadAllData = useCallback(async () => {
    setLoadingData(true);
    setDataError(null);
    try {
      const [skusRes, packsRes, ordersRes, feriaRes, movementsRes, settingsRes] = await Promise.all([
        apiRequest<{ skus: SKU[] }>('/api/skus'),
        apiRequest<{ packs: Pack[] }>('/api/packs'),
        apiRequest<{ orders: Order[] }>('/api/orders'),
        apiRequest<{ sessions: FeriaSession[] }>('/api/feria/sessions'),
        apiRequest<{ movements: StockMovement[] }>('/api/v1/movements?limit=150'),
        apiRequest<{ settings: SystemSettings }>('/api/v1/settings'),
      ]);
      setSkus(skusRes.skus);
      setPacks(packsRes.packs);
      setOrders(ordersRes.orders);
      setFeriaSessions(feriaRes.sessions);
      setMovements(movementsRes.movements);
      if (settingsRes.settings) {
        setSettings(settingsRes.settings);
      }
    } catch (err) {
      setDataError(err instanceof Error ? err.message : 'No se pudieron sincronizar los datos.');
    } finally {
      setLoadingData(false);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = onIdTokenChanged(auth, async (fbUser) => {
      if (!fbUser) {
        setAuthToken(null);
        setUser(null);
        setAuthChecked(true);
        return;
      }

      try {
        const token = await fbUser.getIdToken();
        setAuthToken(token);
        const me = await apiRequest<{ user: AuthUser }>('/api/auth/me');
        setAuthError(null);
        setUser(me.user);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'No se pudo validar tu acceso.';
        setAuthError(msg);
        await signOut(auth).catch(() => undefined);
        setAuthToken(null);
        setUser(null);
      } finally {
        setAuthChecked(true);
      }
    });

    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (user) {
      void loadAllData();
    }
  }, [user, loadAllData]);

  const handleLogout = async () => {
    await signOut(auth).catch(() => undefined);
    setAuthToken(null);
    setAuthError(null);
    setUser(null);
  };

  if (!authChecked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        Cargando La Bodeguita de la Melivilu...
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

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Desktop / Tablet Sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-slate-200 bg-white md:flex">
        <div className="flex h-16 flex-col justify-center border-b border-slate-200 px-5">
          <span className="font-display text-sm font-bold leading-tight tracking-tight text-slate-900">
            La Bodeguita de la Melivilu
          </span>
          <span className="text-[11px] font-medium text-emerald-700">
            Online + Feria Colina
          </span>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTab(item.key)}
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

      {/* Main Content Area */}
      <div className="pb-16 md:pb-8 md:pl-60">
        {/* Top Bar Contract: <= 48px on mobile so sticky top+bottom <= 15% */}
        <header className="sticky top-0 z-20 flex h-12 items-center justify-between gap-2 border-b border-slate-200 bg-white/95 px-3 backdrop-blur-xs sm:h-16 sm:px-6">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-display text-sm font-bold tracking-tight text-slate-900 md:hidden truncate">
              Melivilu
            </span>
            <span className="hidden text-sm font-semibold text-slate-800 md:inline truncate">
              {NAV_ITEMS.find((i) => i.key === activeTab)?.label}
            </span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className={`inline-flex h-11 w-11 items-center justify-center rounded-lg border md:hidden ${
                activeTab === 'settings'
                  ? 'border-emerald-600 bg-emerald-50 text-emerald-700'
                  : 'border-slate-200 bg-white text-slate-600'
              }`}
              aria-label="Configuración"
            >
              <Settings className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('architecture')}
              className={`inline-flex h-11 w-11 items-center justify-center rounded-lg border md:hidden ${
                activeTab === 'architecture'
                  ? 'border-emerald-600 bg-emerald-50 text-emerald-700'
                  : 'border-slate-200 bg-white text-slate-600'
              }`}
              aria-label="Código Go y SQL"
            >
              <Code2 className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => void loadAllData()}
              disabled={loadingData}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              aria-label="Actualizar datos"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingData ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Actualizar</span>
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 md:hidden"
              aria-label="Cerrar sesión"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </header>

        <main className="mx-auto max-w-7xl p-4 sm:p-6">
          {dataError && (
            <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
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

          {activeTab === 'dashboard' && (
            <DashboardView settings={settings} onNavigate={(t) => setActiveTab(t)} />
          )}
          {activeTab === 'inventory' && (
            <InventoryView
              skus={skus}
              movements={movements}
              settings={settings}
              userRole={user.role}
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
        </main>
      </div>

      {/* Mobile / Small Tablet Bottom Tab Bar (h-14 = 56px; top 48px + bottom 56px = 104px) */}
      <nav
        aria-label="Navegación principal móvil"
        className="fixed bottom-0 left-0 right-0 z-30 grid h-14 grid-cols-5 border-t border-slate-200 bg-white/95 backdrop-blur-xs md:hidden"
      >
        {mobileBottomNav.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setActiveTab(item.key)}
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

      <OfflineIndicator />
    </div>
  );
}
