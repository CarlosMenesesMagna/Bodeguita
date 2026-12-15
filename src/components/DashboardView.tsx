import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Calendar,
  Clock,
  Percent,
  ShoppingBag,
  ShoppingCart,
  Store,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiRequest } from '../lib/api';
import { formatCLP, formatShortDate } from '../lib/format';
import type {
  DailySalesPoint,
  DashboardMetrics,
  FeriaSession,
  Order,
  POSSale,
  SystemSettings,
} from '../types';

interface DashboardViewProps {
  settings: SystemSettings;
  initialMetrics?: DashboardMetrics | null;
  orders?: Order[];
  feriaSessions?: FeriaSession[];
  posSales?: POSSale[];
  onNavigate: (tab: 'inventory' | 'orders' | 'packs' | 'feria') => void;
}

type DateRangePreset = 'week' | 'month' | 'custom';

function toLocalDateKey(dt: Date): string {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatAxisCLP(value: number): string {
  if (value === 0) return '$0';
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `$${Math.round(value / 1_000)}k`;
  return `$${value}`;
}

function SalesTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ payload: DailySalesPoint }>;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0].payload;
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs shadow-sm">
      <div className="font-semibold text-slate-900">
        {point.label} · <span className="font-mono text-slate-500">{point.date}</span>
      </div>
      <div className="mt-1 font-mono text-sm font-bold text-emerald-700 tabular-nums">
        {formatCLP(point.totalCLP)}
      </div>
      <div className="mt-1 space-y-0.5 text-[11px] text-slate-500 tabular-nums">
        <div>Online: {formatCLP(point.onlineCLP)}</div>
        <div>Feria: {formatCLP(point.feriaCLP)}</div>
        <div>POS: {formatCLP(point.posCLP ?? 0)}</div>
      </div>
    </div>
  );
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  settings,
  initialMetrics,
  orders,
  feriaSessions,
  posSales,
  onNavigate,
}) => {
  const [range, setRange] = useState<DateRangePreset>('month');
  const [customFrom, setCustomFrom] = useState(() =>
    new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)
  );
  const [customTo, setCustomTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(initialMetrics ?? null);
  const [loading, setLoading] = useState(!initialMetrics);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (range === 'month' && initialMetrics) {
      setMetrics(initialMetrics);
      setLoading(false);
    }
  }, [initialMetrics, range]);

  const loadMetrics = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs =
        range === 'custom'
          ? `range=custom&from=${encodeURIComponent(customFrom)}&to=${encodeURIComponent(customTo)}`
          : `range=${range}`;
      const data = await apiRequest<DashboardMetrics>(`/api/v1/dashboard/metrics?${qs}`);
      setMetrics(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron cargar las métricas de capital');
    } finally {
      setLoading(false);
    }
  }, [range, customFrom, customTo]);

  useEffect(() => {
    if (range === 'month' && initialMetrics) {
      return;
    }
    void loadMetrics();
  }, [loadMetrics, range, initialMetrics]);

  const salesHistory7d = useMemo<DailySalesPoint[]>(() => {
    if (metrics?.salesHistory7d && metrics.salesHistory7d.length > 0) {
      return metrics.salesHistory7d;
    }

    const buckets = new Map<string, DailySalesPoint>();
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    for (let offset = 6; offset >= 0; offset -= 1) {
      const dt = new Date(today);
      dt.setDate(today.getDate() - offset);
      const key = toLocalDateKey(dt);
      const shortDay = dt
        .toLocaleDateString('es-CL', { weekday: 'short', day: 'numeric' })
        .replace('.', '');
      buckets.set(key, {
        date: key,
        label: offset === 0 ? 'Hoy' : shortDay.charAt(0).toUpperCase() + shortDay.slice(1),
        onlineCLP: 0,
        feriaCLP: 0,
        posCLP: 0,
        totalCLP: 0,
        operationsCount: 0,
      });
    }

    for (const order of orders ?? []) {
      if (order.status !== 'pagado' && order.status !== 'despachado') continue;
      const dt = new Date(order.paidAt || order.createdAt);
      if (Number.isNaN(dt.getTime())) continue;
      const bucket = buckets.get(toLocalDateKey(dt));
      if (!bucket) continue;
      const revenue = Math.max(0, order.totalCLP - (order.shippingCostCLP || 0));
      bucket.onlineCLP += revenue;
      bucket.totalCLP += revenue;
      bucket.operationsCount += 1;
    }

    for (const sess of feriaSessions ?? []) {
      if (sess.status !== 'cerrada') continue;
      const rawDate = sess.sessionDate || sess.closedAt || sess.openedAt;
      const key = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
        ? rawDate
        : (() => {
            const dt = new Date(rawDate);
            return Number.isNaN(dt.getTime()) ? '' : toLocalDateKey(dt);
          })();
      const bucket = buckets.get(key);
      if (!bucket) continue;
      const revenue = Math.max(0, sess.estimatedRevenueCLP || 0);
      bucket.feriaCLP += revenue;
      bucket.totalCLP += revenue;
      bucket.operationsCount += 1;
    }

    for (const sale of posSales ?? []) {
      if (sale.status !== 'completada') continue;
      const dt = new Date(sale.createdAt);
      if (Number.isNaN(dt.getTime())) continue;
      const bucket = buckets.get(toLocalDateKey(dt));
      if (!bucket) continue;
      bucket.posCLP = (bucket.posCLP ?? 0) + sale.totalCLP;
      bucket.totalCLP += sale.totalCLP;
      bucket.operationsCount += 1;
    }

    return Array.from(buckets.values());
  }, [orders, feriaSessions, posSales, metrics?.salesHistory7d]);

  const total7dSalesCLP = useMemo(
    () => salesHistory7d.reduce((acc, day) => acc + day.totalCLP, 0),
    [salesHistory7d]
  );

  if (loading && !metrics) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
        Calculando capital y márgenes en tiempo real...
      </div>
    );
  }

  if (error && !metrics) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">
        {error}
      </div>
    );
  }

  if (!metrics) return null;

  const posChannel = metrics.posChannel ?? { count: 0, revenueCLP: 0, cogsCLP: 0, netMarginCLP: 0, marginPct: 0 };
  const totalPeriodRevenue =
    metrics.onlineChannel.revenueCLP +
    metrics.feriaChannel.revenueCLP +
    posChannel.revenueCLP;
  const totalPeriodMargin =
    metrics.onlineChannel.netMarginCLP +
    metrics.feriaChannel.netMarginCLP +
    posChannel.netMarginCLP;
  const totalPeriodMarginPct =
    totalPeriodRevenue > 0 ? (totalPeriodMargin * 100) / totalPeriodRevenue : 0;
  const currentMarginPct = metrics.currentAverageMarginPct ?? metrics.projectedMarginPct;
  const marginMeetsTarget = currentMarginPct >= settings.targetMarginPct;
  const currentMonthLabel = new Date().toLocaleDateString('es-CL', {
    month: 'long',
    year: 'numeric',
  });

  return (
    <div className="space-y-6">
      {/* Tarjetas de resumen ejecutivo de alto nivel */}
      <section aria-label="Resumen general del negocio" className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="flex h-full flex-col justify-between rounded-xl border border-slate-200 bg-white p-5">
          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-slate-500">Ventas Totales del Mes</p>
              <Wallet className="h-4 w-4 text-emerald-600 shrink-0" />
            </div>
            <p className="mt-2 font-mono text-xl sm:text-2xl font-bold text-slate-900 tabular-nums">
              {formatCLP(metrics.monthlySalesTotalCLP ?? 0)}
            </p>
          </div>
          <p className="mt-2 font-mono text-xs text-slate-500 tabular-nums">
            {metrics.monthlyOrdersCount ?? 0} online · {metrics.monthlyPosCount ?? 0} POS · {metrics.monthlyFeriaCount ?? 0} ferias · {currentMonthLabel}
          </p>
        </div>

        <div className="flex h-full flex-col justify-between rounded-xl border border-slate-200 bg-white p-5">
          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-slate-500">Margen Promedio Actual</p>
              <Percent className="h-4 w-4 text-emerald-600 shrink-0" />
            </div>
            <p
              className={`mt-2 font-mono text-xl sm:text-2xl font-bold tabular-nums ${
                marginMeetsTarget ? 'text-emerald-700' : 'text-amber-700'
              }`}
            >
              {currentMarginPct.toFixed(1)}%
            </p>
          </div>
          <p className="mt-2 font-mono text-xs text-slate-500 tabular-nums">
            {metrics.currentMarginSource === 'real'
              ? 'Margen real vendido este mes'
              : 'Margen catálogo activo'}{' '}
            · meta {settings.targetMarginPct}%
          </p>
        </div>

        <div className="flex h-full flex-col justify-between rounded-xl border border-slate-200 bg-white p-5">
          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-slate-500">Pedidos en curso</p>
              <ShoppingBag className="h-4 w-4 text-slate-600 shrink-0" />
            </div>
            <div className="mt-2 flex items-baseline justify-between gap-3">
              <p className="font-mono text-xl sm:text-2xl font-bold text-slate-900 tabular-nums">
                {metrics.activeOrdersCount ?? 0}
              </p>
              <button
                type="button"
                onClick={() => onNavigate('orders')}
                className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline whitespace-nowrap shrink-0"
              >
                <span>Ver pedidos</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          <p className="mt-2 font-mono text-xs text-slate-500 tabular-nums">
            {metrics.pendingPaymentOrdersCount ?? 0} por pagar · {metrics.readyToDispatchOrdersCount ?? 0} por despachar
          </p>
        </div>
      </section>

      {/* Filtro de período */}
      <section className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Capital de Trabajo y Rentabilidad por Canal
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Valorización real a costo de reposición, margen objetivo ({settings.targetMarginPct}%) y alertas de merma.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
            {(
              [
                ['week', 'Esta semana'],
                ['month', 'Últimos 30d'],
                ['custom', 'Personalizado'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setRange(key)}
                className={`min-h-[36px] rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  range === key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {range === 'custom' && (
            <div className="flex flex-wrap items-center gap-2">
              <Calendar className="h-4 w-4 text-slate-400 shrink-0" />
              <input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-xs tabular-nums"
              />
              <span className="text-xs text-slate-400">a</span>
              <input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-xs tabular-nums"
              />
            </div>
          )}
        </div>
      </section>

      {/* Strip 4 KPIs de Capital */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="flex h-full flex-col justify-between rounded-xl border border-slate-200 bg-white p-5">
          <div>
            <p className="text-xs font-medium text-slate-500">Capital Inmovilizado (Costo)</p>
            <p className="mt-2 font-mono text-xl sm:text-2xl font-bold text-slate-900 tabular-nums">
              {formatCLP(metrics.capitalCostCLP)}
            </p>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Mercadería física activa en bodega y feria
          </p>
        </div>

        <div className="flex h-full flex-col justify-between rounded-xl border border-slate-200 bg-white p-5">
          <div>
            <p className="text-xs font-medium text-slate-500">Valor Potencial de Venta</p>
            <p className="mt-2 font-mono text-xl sm:text-2xl font-bold text-slate-900 tabular-nums">
              {formatCLP(metrics.potentialRetailCLP)}
            </p>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Ingresos brutos estimados a precio catálogo
          </p>
        </div>

        <div className="flex h-full flex-col justify-between rounded-xl border border-slate-200 bg-white p-5">
          <div>
            <p className="text-xs font-medium text-slate-500">Ganancia Bruta Proyectada</p>
            <p className="mt-2 font-mono text-xl sm:text-2xl font-bold text-emerald-700 tabular-nums">
              {formatCLP(metrics.projectedGrossProfitCLP)}
            </p>
          </div>
          <p className="mt-2 font-mono text-xs text-slate-600 tabular-nums">
            Margen teórico {metrics.projectedMarginPct.toFixed(1)}% · meta {settings.targetMarginPct}%
          </p>
        </div>

        <div className="flex h-full flex-col justify-between rounded-xl border border-slate-200 bg-white p-5">
          <div>
            <p className="text-xs font-medium text-slate-500">Margen Neto Período</p>
            <p className="mt-2 font-mono text-xl sm:text-2xl font-bold text-emerald-700 tabular-nums">
              {formatCLP(totalPeriodMargin)}
            </p>
          </div>
          <p className="mt-2 font-mono text-xs text-slate-600 tabular-nums">
            {totalPeriodMarginPct.toFixed(1)}% s/ ventas de {formatCLP(totalPeriodRevenue)}
          </p>
        </div>
      </section>

      {/* Comparativa de Canales: Online · Venta POS · Feria Colina */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {[
          {
            key: 'online',
            title: 'Canal Online',
            subtitle: 'Bot / TikTok / IG',
            countLabel: `${metrics.onlineChannel.count} pagados`,
            icon: ShoppingBag,
            iconClass: 'text-emerald-600',
            data: metrics.onlineChannel,
          },
          {
            key: 'pos',
            title: 'Punto de Venta (POS)',
            subtitle: 'Caja presencial directa',
            countLabel: `${posChannel.count} ventas`,
            icon: ShoppingCart,
            iconClass: 'text-emerald-600',
            data: posChannel,
          },
          {
            key: 'feria',
            title: 'Feria Libre Colina',
            subtitle: 'Jornadas presenciales',
            countLabel: `${metrics.feriaChannel.count} cerradas`,
            icon: Store,
            iconClass: 'text-slate-700',
            data: metrics.feriaChannel,
          },
        ].map((ch) => {
          const Icon = ch.icon;
          return (
            <div key={ch.key} className="flex h-full flex-col justify-between rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2 min-w-0">
                  <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${ch.iconClass}`} />
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-semibold text-slate-900">{ch.title}</h3>
                    <p className="text-[11px] text-slate-500">{ch.subtitle}</p>
                  </div>
                </div>
                <span className="font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap shrink-0">
                  {ch.countLabel}
                </span>
              </div>

              <dl className="mt-4 divide-y divide-slate-100 border-t border-slate-100 text-xs">
                <div className="flex items-center justify-between gap-2 py-2.5">
                  <dt className="text-slate-500">Ingresos Brutos</dt>
                  <dd className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                    {formatCLP(ch.data.revenueCLP)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2 py-2.5">
                  <dt className="text-slate-500">Costo (COGS)</dt>
                  <dd className="font-mono text-sm font-semibold text-slate-700 tabular-nums">
                    {formatCLP(ch.data.cogsCLP)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2 pt-2.5">
                  <dt className="text-slate-500">Margen Neto</dt>
                  <dd className="text-right font-mono tabular-nums">
                    <span className="text-sm font-bold text-emerald-700">
                      {formatCLP(ch.data.netMarginCLP)}
                    </span>
                    <span className="ml-1.5 text-[11px] text-slate-500">
                      ({ch.data.marginPct.toFixed(1)}%)
                    </span>
                  </dd>
                </div>
              </dl>
            </div>
          );
        })}
      </section>

      {/* Histórico de ventas (últimos 7 días) */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2 min-w-0">
            <BarChart3 className="mt-0.5 h-4 w-4 text-emerald-600 shrink-0" />
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-slate-900">Histórico de ventas</h3>
              <p className="text-xs text-slate-500">
                Ventas totales de los últimos 7 días (Online pagado + POS + Feria Colina cerrada).
              </p>
            </div>
          </div>

          <div className="text-left sm:text-right shrink-0">
            <div className="text-[11px] font-medium text-slate-500">Total últimos 7 días</div>
            <div className="font-mono text-lg font-bold text-slate-900 tabular-nums">
              {formatCLP(total7dSalesCLP)}
            </div>
          </div>
        </div>

        <div className="mt-4 h-60 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={salesHistory7d} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid stroke="#f1f5f9" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="label"
                axisLine={false}
                tickLine={false}
                tick={{ fill: '#64748b', fontSize: 11 }}
              />
              <YAxis
                axisLine={false}
                tickLine={false}
                width={52}
                tickFormatter={formatAxisCLP}
                tick={{ fill: '#64748b', fontSize: 11 }}
              />
              <Tooltip
                cursor={{ fill: '#f8fafc' }}
                content={<SalesTooltip />}
              />
              <Bar
                dataKey="totalCLP"
                name="Ventas totales"
                fill="#059669"
                radius={[6, 6, 0, 0]}
                maxBarSize={44}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>

        {total7dSalesCLP === 0 && (
          <p className="mt-2 text-center text-xs text-slate-400">
            Sin ventas pagadas ni jornadas cerradas en los últimos 7 días.
          </p>
        )}
      </section>

      {/* Alertas Accionables: Stock Crítico y Vencimientos */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="flex h-full flex-col rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
              <h3 className="truncate text-sm font-semibold text-slate-900">
                Stock Crítico ({metrics.criticalStockAlerts.length})
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('inventory')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline whitespace-nowrap shrink-0"
            >
              <span>Reponer en Inventario</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {metrics.criticalStockAlerts.length === 0 ? (
            <p className="mt-4 text-xs text-slate-500">
              Todos los productos superan su stock mínimo configurado.
            </p>
          ) : (
            <ul className="mt-1 divide-y divide-slate-100 text-xs">
              {metrics.criticalStockAlerts.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <div className="truncate font-medium text-slate-900">{item.label}</div>
                    <div className="truncate font-mono text-[11px] text-slate-500 tabular-nums">
                      {item.skuCode} · Mínimo {item.threshold} u. · Reponer 12 u.: {formatCLP(item.restockCost12CLP)}
                    </div>
                  </div>
                  <span className="font-mono font-bold text-amber-700 tabular-nums shrink-0">
                    {item.stockDisponible} disp.
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex h-full flex-col rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2 min-w-0">
              <Clock className="h-4 w-4 text-red-600 shrink-0" />
              <h3 className="truncate text-sm font-semibold text-slate-900">
                Próximos a Vencer ≤ {settings.expirationAlertDays}d ({metrics.expiringAlerts.length})
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('packs')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline whitespace-nowrap shrink-0"
            >
              <span>Crear Pack FEFO</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {metrics.expiringAlerts.length === 0 ? (
            <p className="mt-4 text-xs text-slate-500">
              Sin SKUs dentro de la ventana de alerta de vencimiento ({settings.expirationAlertDays} días).
            </p>
          ) : (
            <ul className="mt-1 divide-y divide-slate-100 text-xs">
              {metrics.expiringAlerts.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <div className="truncate font-medium text-slate-900">{item.label}</div>
                    <div className="truncate font-mono text-[11px] text-slate-500 tabular-nums">
                      Vence {formatShortDate(item.expiresAt)} · {item.stockFisico} u. · Riesgo: {formatCLP(item.capitalAtRiskCLP)}
                    </div>
                  </div>
                  <span className="font-mono font-bold text-red-700 tabular-nums shrink-0">
                    {item.daysLeft <= 0 ? 'Vencido' : `${item.daysLeft}d`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* Desglose de Capital por Marca + Top Rotación vs Baja Rotación */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="flex h-full flex-col rounded-xl border border-slate-200 bg-white p-5">
          <div className="border-b border-slate-100 pb-3">
            <h3 className="text-sm font-semibold text-slate-900">Capital Inmovilizado por Marca</h3>
          </div>
          <div className="mt-4 space-y-3.5">
            {metrics.byBrand.map((b) => (
              <div key={b.brand} className="space-y-1.5">
                <div className="flex items-baseline justify-between gap-3 text-xs">
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="truncate font-semibold text-slate-800">{b.brand}</span>
                    <span className="font-mono font-normal text-slate-500 tabular-nums shrink-0">
                      {b.totalUnits} u.
                    </span>
                  </span>
                  <span className="font-mono text-slate-900 tabular-nums whitespace-nowrap shrink-0">
                    <strong>{formatCLP(b.costCapitalCLP)}</strong>{' '}
                    <span className="text-slate-400">({b.shareOfCapitalPct.toFixed(1)}%)</span>
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-emerald-600"
                    style={{ width: `${Math.min(100, Math.max(2, b.shareOfCapitalPct))}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="flex h-full flex-col rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
            <TrendingUp className="h-4 w-4 text-emerald-600 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-900">
              Productos Más Vendidos vs Baja Rotación
            </h3>
          </div>

          <div className="mt-4 space-y-4">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                Top rotación en período
              </div>
              {metrics.topSelling.length === 0 ? (
                <p className="mt-1.5 text-xs text-slate-500">Sin ventas registradas en este rango.</p>
              ) : (
                <ul className="mt-2 divide-y divide-slate-100 text-xs">
                  {metrics.topSelling.map((p) => (
                    <li key={p.skuId} className="flex items-center justify-between gap-2 py-2">
                      <span className="truncate font-medium text-slate-800">{p.label}</span>
                      <span className="font-mono text-slate-600 tabular-nums shrink-0">
                        <strong className="text-emerald-700">{p.totalUnits} u.</strong>{' '}
                        <span className="text-slate-400">
                          (On {p.onlineUnits} · Fer {p.feriaUnits})
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {metrics.lowRotationSKUs.length > 0 && (
              <div className="border-t border-slate-100 pt-3">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-700">
                  Sin movimiento en período ({metrics.lowRotationSKUs.length} SKUs)
                </div>
                <ul className="mt-2 divide-y divide-slate-100 text-xs">
                  {metrics.lowRotationSKUs.slice(0, 4).map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-2 py-2">
                      <span className="truncate text-slate-700">{p.label}</span>
                      <span className="font-mono text-slate-500 tabular-nums shrink-0">
                        {p.stockFisico} u. · {formatCLP(p.capitalCostCLP)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Valorización detallada por SKU */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <h3 className="text-sm font-semibold text-slate-900">
          Desglose de Capitalización y Margen por SKU
        </h3>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 font-semibold text-slate-500">
                <th className="py-2.5 pr-4">Producto · Sabor · Gramaje</th>
                <th className="px-3 py-2.5 text-right">Stock Físico</th>
                <th className="px-3 py-2.5 text-right">Costo Unit.</th>
                <th className="px-3 py-2.5 text-right">Precio Venta</th>
                <th className="px-3 py-2.5 text-right">Margen</th>
                <th className="px-3 py-2.5 text-right">Capital Costo</th>
                <th className="py-2.5 pl-3 text-right">Valor Venta</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {metrics.bySKU.map((s) => {
                const belowTarget = s.marginPct < settings.targetMarginPct;
                return (
                  <tr key={s.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 pr-4">
                      <div className="font-medium text-slate-900">
                        {s.brand} · {s.name}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {s.flavor} · {s.weightGrams}g · <span className="font-mono">{s.skuCode}</span>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">{s.stockFisico} u.</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-600">
                      {formatCLP(s.unitCostCLP)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-900">
                      {formatCLP(s.salePriceCLP)}
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right font-mono font-semibold tabular-nums ${
                        belowTarget ? 'text-amber-700' : 'text-emerald-700'
                      }`}
                    >
                      {s.marginPct.toFixed(1)}%
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums">
                      {formatCLP(s.capitalCostCLP)}
                    </td>
                    <td className="py-2.5 pl-3 text-right font-mono text-slate-700 tabular-nums">
                      {formatCLP(s.retailValueCLP)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
