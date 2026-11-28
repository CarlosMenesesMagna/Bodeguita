import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ArrowRight, Calendar, Clock, ShoppingBag, Store, TrendingUp } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatCLP, formatShortDate } from '../lib/format';
import type { DashboardMetrics, SystemSettings } from '../types';

interface DashboardViewProps {
  settings: SystemSettings;
  onNavigate: (tab: 'inventory' | 'orders' | 'packs' | 'feria') => void;
}

type DateRangePreset = 'week' | 'month' | 'custom';

export const DashboardView: React.FC<DashboardViewProps> = ({ settings, onNavigate }) => {
  const [range, setRange] = useState<DateRangePreset>('month');
  const [customFrom, setCustomFrom] = useState(() =>
    new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)
  );
  const [customTo, setCustomTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
    void loadMetrics();
  }, [loadMetrics]);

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

  const totalPeriodRevenue = metrics.onlineChannel.revenueCLP + metrics.feriaChannel.revenueCLP;
  const totalPeriodMargin = metrics.onlineChannel.netMarginCLP + metrics.feriaChannel.netMarginCLP;
  const totalPeriodMarginPct =
    totalPeriodRevenue > 0 ? (totalPeriodMargin * 100) / totalPeriodRevenue : 0;

  return (
    <div className="space-y-6">
      {/* Filtro de período */}
      <section className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Capital de Trabajo y Rentabilidad por Canal
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Valorización real a costo de reposición, margen objetivo ({settings.targetMarginPct}%) y alertas de merma.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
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
            <div className="flex items-center gap-2">
              <Calendar className="h-4 w-4 text-slate-400" />
              <input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="min-h-[38px] rounded-lg border border-slate-300 px-2.5 font-mono text-xs"
              />
              <span className="text-xs text-slate-400">a</span>
              <input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="min-h-[38px] rounded-lg border border-slate-300 px-2.5 font-mono text-xs"
              />
            </div>
          )}
        </div>
      </section>

      {/* Strip 4 KPIs de Capital */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Capital Inmovilizado (Costo)</p>
          <p className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
            {formatCLP(metrics.capitalCostCLP)}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Mercadería física activa en bodega y feria
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Valor Potencial de Venta</p>
          <p className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
            {formatCLP(metrics.potentialRetailCLP)}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Ingresos brutos estimados a precio catálogo
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Ganancia Bruta Proyectada</p>
          <p className="mt-2 font-mono text-2xl font-bold text-emerald-700 tabular-nums">
            {formatCLP(metrics.projectedGrossProfitCLP)}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-600 tabular-nums">
            Margen teórico {metrics.projectedMarginPct.toFixed(1)}% · meta {settings.targetMarginPct}%
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Margen Neto Período</p>
          <p className="mt-2 font-mono text-2xl font-bold text-emerald-700 tabular-nums">
            {formatCLP(totalPeriodMargin)}
          </p>
          <p className="mt-1 font-mono text-xs text-slate-600 tabular-nums">
            {totalPeriodMarginPct.toFixed(1)}% s/ ventas de {formatCLP(totalPeriodRevenue)}
          </p>
        </div>
      </section>

      {/* Comparativa Canal Online vs Feria Libre */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShoppingBag className="h-4 w-4 text-emerald-600" />
              <h3 className="text-sm font-semibold text-slate-900">Canal Online (Bot / TikTok / IG)</h3>
            </div>
            <span className="font-mono text-xs text-slate-500 tabular-nums">
              {metrics.onlineChannel.count} pedidos pagados
            </span>
          </div>

          <div className="mt-4 grid grid-cols-3 gap-4 border-t border-slate-100 pt-4">
            <div>
              <div className="text-xs text-slate-500">Ingresos Brutos</div>
              <div className="mt-1 font-mono text-lg font-bold text-slate-900 tabular-nums">
                {formatCLP(metrics.onlineChannel.revenueCLP)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Costo (COGS)</div>
              <div className="mt-1 font-mono text-lg font-semibold text-slate-700 tabular-nums">
                {formatCLP(metrics.onlineChannel.cogsCLP)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Margen Neto</div>
              <div className="mt-1 font-mono text-lg font-bold text-emerald-700 tabular-nums">
                {formatCLP(metrics.onlineChannel.netMarginCLP)}
              </div>
              <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                {metrics.onlineChannel.marginPct.toFixed(1)}%
              </div>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Store className="h-4 w-4 text-slate-700" />
              <h3 className="text-sm font-semibold text-slate-900">Canal Presencial (Feria Libre Colina)</h3>
            </div>
            <span className="font-mono text-xs text-slate-500 tabular-nums">
              {metrics.feriaChannel.count} jornadas cerradas
            </span>
          </div>

          <div className="mt-4 grid grid-cols-3 gap-4 border-t border-slate-100 pt-4">
            <div>
              <div className="text-xs text-slate-500">Ingresos Brutos</div>
              <div className="mt-1 font-mono text-lg font-bold text-slate-900 tabular-nums">
                {formatCLP(metrics.feriaChannel.revenueCLP)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Costo (COGS)</div>
              <div className="mt-1 font-mono text-lg font-semibold text-slate-700 tabular-nums">
                {formatCLP(metrics.feriaChannel.cogsCLP)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Margen Neto</div>
              <div className="mt-1 font-mono text-lg font-bold text-emerald-700 tabular-nums">
                {formatCLP(metrics.feriaChannel.netMarginCLP)}
              </div>
              <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                {metrics.feriaChannel.marginPct.toFixed(1)}%
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Alertas Accionables: Stock Crítico y Vencimientos */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600" />
              <h3 className="text-sm font-semibold text-slate-900">
                Stock Crítico ({metrics.criticalStockAlerts.length})
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('inventory')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline"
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
            <ul className="mt-3 divide-y divide-slate-100 text-xs">
              {metrics.criticalStockAlerts.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <div className="truncate font-medium text-slate-900">{item.label}</div>
                    <div className="font-mono text-[11px] text-slate-500 tabular-nums">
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

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-red-600" />
              <h3 className="text-sm font-semibold text-slate-900">
                Próximos a Vencer ≤ {settings.expirationAlertDays}d ({metrics.expiringAlerts.length})
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('packs')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline"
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
            <ul className="mt-3 divide-y divide-slate-100 text-xs">
              {metrics.expiringAlerts.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <div className="truncate font-medium text-slate-900">{item.label}</div>
                    <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                      Vence {formatShortDate(item.expiresAt)} · {item.stockFisico} u. · Capital en riesgo: {formatCLP(item.capitalAtRiskCLP)}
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
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">Capital Inmovilizado por Marca</h3>
          <div className="mt-4 space-y-3.5">
            {metrics.byBrand.map((b) => (
              <div key={b.brand} className="space-y-1.5">
                <div className="flex items-baseline justify-between text-xs">
                  <span className="font-semibold text-slate-800">
                    {b.brand}
                    <span className="ml-2 font-mono font-normal text-slate-500 tabular-nums">
                      {b.totalUnits} u.
                    </span>
                  </span>
                  <span className="font-mono text-slate-900 tabular-nums">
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

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2">
            <TrendingUp className="h-4 w-4 text-emerald-600" />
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
