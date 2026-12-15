import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Bug,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Sliders,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatCLP } from '../lib/format';
import type {
  AuthUser,
  CriticalErrorCategory,
  CriticalErrorLog,
  Pack,
  SKU,
  SystemSettings,
  TeamMember,
} from '../types';

interface SettingsViewProps {
  user: AuthUser;
  settings: SystemSettings;
  skus: SKU[];
  onRefresh: () => Promise<void>;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  user,
  settings,
  skus,
  onRefresh,
}) => {
  const [form, setForm] = useState<SystemSettings>(settings);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  // Edición rápida de precios/costos por SKU
  const [skuSearch, setSkuSearch] = useState('');
  const [priceDrafts, setPriceDrafts] = useState<
    Record<string, { unitCostCLP: number; salePriceCLP: number }>
  >({});
  const [savingSkuId, setSavingSkuId] = useState<string | null>(null);
  const [savedSkuId, setSavedSkuId] = useState<string | null>(null);
  const [skuPriceError, setSkuPriceError] = useState<string | null>(null);

  // Packs activos / inactivos
  const [allPacks, setAllPacks] = useState<Pack[]>([]);
  const [togglingPackId, setTogglingPackId] = useState<string | null>(null);

  // Equipo autorizado (Google Sign-In)
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [loadingTeam, setLoadingTeam] = useState(false);
  const [memberEmail, setMemberEmail] = useState('');
  const [memberName, setMemberName] = useState('');
  const [memberRole, setMemberRole] = useState<'admin' | 'operador'>('admin');
  const [savingMember, setSavingMember] = useState(false);
  const [teamFeedback, setTeamFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [removingEmail, setRemovingEmail] = useState<string | null>(null);

  // Preparación / Limpieza para producción
  const [confirmResetMode, setConfirmResetMode] = useState<'clear_activity' | 'wipe_all' | null>(null);
  const [zeroStockOnReset, setZeroStockOnReset] = useState(false);
  const [resettingProd, setResettingProd] = useState(false);
  const [resetFeedback, setResetFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Registro de Eventos Críticos (Admin)
  const [errorLogs, setErrorLogs] = useState<CriticalErrorLog[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [logFilter, setLogFilter] = useState<'all' | CriticalErrorCategory>('all');
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);
  const [clearingLogs, setClearingLogs] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);

  // Token de Acceso Bot WhatsApp (Admin)
  const [botTokenStatus, setBotTokenStatus] = useState<{
    configuredViaEnv: boolean;
    hasDbToken: boolean;
    label: string;
    tokenPrefix: string;
    createdBy: string;
    updatedAt: string | null;
  } | null>(null);
  const [loadingBotToken, setLoadingBotToken] = useState(false);
  const [rotatingBotToken, setRotatingBotToken] = useState(false);
  const [revokingBotToken, setRevokingBotToken] = useState(false);
  const [revealedBotToken, setRevealedBotToken] = useState<string | null>(null);
  const [copiedBotToken, setCopiedBotToken] = useState(false);
  const [botTokenError, setBotTokenError] = useState<string | null>(null);

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  useEffect(() => {
    const drafts: Record<string, { unitCostCLP: number; salePriceCLP: number }> = {};
    for (const s of skus) {
      drafts[s.id] = { unitCostCLP: s.unitCostCLP, salePriceCLP: s.salePriceCLP };
    }
    setPriceDrafts(drafts);
  }, [skus]);

  const filteredSkus = useMemo(() => {
    const q = skuSearch.trim().toLowerCase();
    if (!q) return skus;
    return skus.filter((s) =>
      `${s.brand} ${s.name} ${s.flavor} ${s.skuCode}`.toLowerCase().includes(q)
    );
  }, [skus, skuSearch]);

  const filteredErrorLogs = useMemo(() => {
    if (logFilter === 'all') return errorLogs;
    return errorLogs.filter((l) => l.category === logFilter);
  }, [errorLogs, logFilter]);

  const loadAllPacks = async () => {
    try {
      const res = await apiRequest<{ packs: Pack[] }>('/api/packs?includeInactive=true');
      setAllPacks(res.packs);
    } catch {
      // ignore
    }
  };

  const loadTeam = async () => {
    if (user.role !== 'admin') return;
    setLoadingTeam(true);
    try {
      const res = await apiRequest<{ members: TeamMember[] }>('/api/v1/team');
      setTeam(res.members);
    } catch {
      // ignore
    } finally {
      setLoadingTeam(false);
    }
  };

  const loadErrorLogs = async () => {
    if (user.role !== 'admin') return;
    setLoadingLogs(true);
    setLogsError(null);
    try {
      const res = await apiRequest<{ logs: CriticalErrorLog[] }>('/api/v1/error-logs?limit=100');
      setErrorLogs(res.logs);
    } catch (err) {
      setLogsError(err instanceof Error ? err.message : 'No se pudo cargar el registro.');
    } finally {
      setLoadingLogs(false);
    }
  };

  const handleClearErrorLogs = async () => {
    setClearingLogs(true);
    setLogsError(null);
    try {
      await apiRequest('/api/v1/error-logs', { method: 'DELETE' });
      setErrorLogs([]);
      setExpandedLogId(null);
    } catch (err) {
      setLogsError(err instanceof Error ? err.message : 'No se pudo limpiar el registro.');
    } finally {
      setClearingLogs(false);
    }
  };

  const loadBotTokenStatus = async () => {
    if (user.role !== 'admin') return;
    setLoadingBotToken(true);
    setBotTokenError(null);
    try {
      const res = await apiRequest<{
        configuredViaEnv: boolean;
        hasDbToken: boolean;
        label: string;
        tokenPrefix: string;
        createdBy: string;
        updatedAt: string | null;
      }>('/api/v1/bot-token');
      setBotTokenStatus(res);
    } catch (err) {
      setBotTokenError(err instanceof Error ? err.message : 'No se pudo consultar el estado del token.');
    } finally {
      setLoadingBotToken(false);
    }
  };

  const handleRotateBotToken = async () => {
    setRotatingBotToken(true);
    setBotTokenError(null);
    setCopiedBotToken(false);
    try {
      const res = await apiRequest<{ token: string; tokenPrefix: string; updatedAt: string }>(
        '/api/v1/bot-token/rotate',
        { method: 'POST' }
      );
      setRevealedBotToken(res.token);
      await loadBotTokenStatus();
    } catch (err) {
      setBotTokenError(err instanceof Error ? err.message : 'No se pudo generar el token.');
    } finally {
      setRotatingBotToken(false);
    }
  };

  const handleRevokeBotToken = async () => {
    setRevokingBotToken(true);
    setBotTokenError(null);
    setRevealedBotToken(null);
    try {
      await apiRequest('/api/v1/bot-token', { method: 'DELETE' });
      await loadBotTokenStatus();
    } catch (err) {
      setBotTokenError(err instanceof Error ? err.message : 'No se pudo revocar el token.');
    } finally {
      setRevokingBotToken(false);
    }
  };

  const handleCopyBotToken = async () => {
    if (!revealedBotToken) return;
    try {
      await navigator.clipboard.writeText(revealedBotToken);
      setCopiedBotToken(true);
      setTimeout(() => setCopiedBotToken(false), 2000);
    } catch {
      // Fallback: user can select text directly
    }
  };

  useEffect(() => {
    void loadAllPacks();
    void loadTeam();
    void loadErrorLogs();
    void loadBotTokenStatus();
  }, [user.role]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setSettingsError(null);
    setSettingsSaved(false);
    try {
      await apiRequest('/api/v1/settings', {
        method: 'PATCH',
        body: JSON.stringify(form),
      });
      await onRefresh();
      setSettingsSaved(true);
      setTimeout(() => setSettingsSaved(false), 2500);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : 'Error guardando parámetros');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveSKUPrices = async (skuId: string) => {
    const draft = priceDrafts[skuId];
    if (!draft) return;
    setSavingSkuId(skuId);
    setSkuPriceError(null);
    try {
      await apiRequest(`/api/skus/${skuId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          unitCostCLP: Number(draft.unitCostCLP),
          salePriceCLP: Number(draft.salePriceCLP),
        }),
      });
      await onRefresh();
      setSavedSkuId(skuId);
      setTimeout(() => setSavedSkuId(null), 1800);
    } catch (err) {
      setSkuPriceError(err instanceof Error ? err.message : 'Error guardando precio');
    } finally {
      setSavingSkuId(null);
    }
  };

  const handleTogglePack = async (pack: Pack) => {
    setTogglingPackId(pack.id);
    try {
      await apiRequest(`/api/packs/${pack.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ active: !pack.active }),
      });
      await Promise.all([loadAllPacks(), onRefresh()]);
    } finally {
      setTogglingPackId(null);
    }
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setTeamFeedback(null);
    setSavingMember(true);
    try {
      await apiRequest('/api/v1/team', {
        method: 'POST',
        body: JSON.stringify({
          email: memberEmail.trim(),
          fullName: memberName.trim(),
          role: memberRole,
          active: true,
        }),
      });
      setMemberEmail('');
      setMemberName('');
      setTeamFeedback({
        type: 'ok',
        text: 'Correo autorizado. Ya puede ingresar con Google desde su PC o tablet.',
      });
      await loadTeam();
    } catch (err) {
      setTeamFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'No se pudo autorizar el correo.',
      });
    } finally {
      setSavingMember(false);
    }
  };

  const handleToggleMemberActive = async (member: TeamMember) => {
    setTeamFeedback(null);
    try {
      await apiRequest('/api/v1/team', {
        method: 'POST',
        body: JSON.stringify({
          email: member.email,
          fullName: member.fullName,
          role: member.role,
          active: !member.active,
        }),
      });
      await loadTeam();
    } catch (err) {
      setTeamFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'No se pudo actualizar el acceso.',
      });
    }
  };

  const handleRemoveMember = async (email: string) => {
    setRemovingEmail(email);
    setTeamFeedback(null);
    try {
      await apiRequest(`/api/v1/team/${encodeURIComponent(email)}`, { method: 'DELETE' });
      await loadTeam();
      setTeamFeedback({ type: 'ok', text: `Acceso revocado para ${email}.` });
    } catch (err) {
      setTeamFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'No se pudo revocar el correo.',
      });
    } finally {
      setRemovingEmail(null);
    }
  };

  const handleResetProduction = async () => {
    if (!confirmResetMode) return;
    setResettingProd(true);
    setResetFeedback(null);
    try {
      await apiRequest('/api/v1/admin/reset-production', {
        method: 'POST',
        body: JSON.stringify({
          mode: confirmResetMode,
          zeroStock: confirmResetMode === 'clear_activity' ? zeroStockOnReset : false,
        }),
      });
      setConfirmResetMode(null);
      setZeroStockOnReset(false);
      await Promise.all([onRefresh(), loadAllPacks()]);
      setResetFeedback({
        type: 'ok',
        text:
          confirmResetMode === 'wipe_all'
            ? 'Bodega vaciada por completo. Ya puedes cargar tu catálogo real desde Inventario.'
            : 'Pedidos, ferias y Kardex de prueba eliminados correctamente.',
      });
    } catch (err) {
      setResetFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Error al reiniciar bodega.',
      });
    } finally {
      setResettingProd(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Parámetros globales editables */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <Sliders className="h-4 w-4 text-emerald-600" />
            <h2 className="text-base font-semibold text-slate-900">
              Parámetros Operativos Editables (Sin tocar código)
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Ajusta reglas de expiración de reservas WhatsApp, alertas de inventario y metas de rentabilidad.
          </p>
        </div>

        <form
          onSubmit={handleSaveSettings}
          className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
        >
          <div>
            <label className="block text-xs font-medium text-slate-700">
              Expiración reserva online (minutos)
            </label>
            <input
              type="number"
              min={5}
              max={1440}
              required
              value={form.reserveExpirationMinutes}
              onChange={(e) =>
                setForm({ ...form, reserveExpirationMinutes: Number(e.target.value) || 30 })
              }
              className="mt-1 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm tabular-nums"
            />
            <p className="mt-1 text-[11px] text-slate-400">
              Libera reservas pendiente_pago vencidas automáticamente.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Umbral global stock crítico (unidades)
            </label>
            <input
              type="number"
              min={0}
              required
              value={form.globalMinStockThreshold}
              onChange={(e) =>
                setForm({ ...form, globalMinStockThreshold: Number(e.target.value) || 0 })
              }
              className="mt-1 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm tabular-nums"
            />
            <p className="mt-1 text-[11px] text-slate-400">
              Se usa cuando un SKU tiene mínimo propio igual a 0.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Alerta anticipada de vencimiento (días)
            </label>
            <input
              type="number"
              min={1}
              max={365}
              required
              value={form.expirationAlertDays}
              onChange={(e) =>
                setForm({ ...form, expirationAlertDays: Number(e.target.value) || 30 })
              }
              className="mt-1 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm tabular-nums"
            />
            <p className="mt-1 text-[11px] text-slate-400">
              Destaca lotes por vencer y prioriza FEFO en packs.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Margen bruto objetivo (%)
            </label>
            <input
              type="number"
              step="0.5"
              min={0}
              max={95}
              required
              value={form.targetMarginPct}
              onChange={(e) =>
                setForm({ ...form, targetMarginPct: Number(e.target.value) || 0 })
              }
              className="mt-1 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm tabular-nums"
            />
            <p className="mt-1 text-[11px] text-slate-400">
              Referencia para evaluar rentabilidad por SKU y pack.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Costo de envío referencial regiones (CLP)
            </label>
            <input
              type="number"
              min={0}
              step={100}
              required
              value={form.defaultShippingCostCLP}
              onChange={(e) =>
                setForm({ ...form, defaultShippingCostCLP: Number(e.target.value) || 0 })
              }
              className="mt-1 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm tabular-nums"
            />
            <p className="mt-1 text-[11px] text-slate-400">
              Se precarga al crear pedidos y en el catálogo del bot.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Duración de sesión tablet/PC (horas)
            </label>
            <input
              type="number"
              min={1}
              max={168}
              required
              value={form.sessionDurationHours}
              onChange={(e) =>
                setForm({ ...form, sessionDurationHours: Number(e.target.value) || 12 })
              }
              className="mt-1 h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm tabular-nums"
            />
            <p className="mt-1 text-[11px] text-slate-400">
              Referencia operativa de renovación de sesión.
            </p>
          </div>

          {settingsError && (
            <div className="sm:col-span-2 lg:col-span-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {settingsError}
            </div>
          )}

          <div className="sm:col-span-2 lg:col-span-3 flex items-center justify-end gap-3 border-t border-slate-100 pt-4">
            {settingsSaved && (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                <Check className="h-4 w-4" />
                Parámetros actualizados
              </span>
            )}
            <button
              type="submit"
              disabled={savingSettings}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
            >
              <Save className="h-4 w-4" />
              <span>{savingSettings ? 'Guardando...' : 'Guardar Parámetros'}</span>
            </button>
          </div>
        </form>
      </section>

      {/* Edición rápida de Costos y Precios por SKU */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-col gap-3 border-b border-slate-100 pb-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Precios de Venta y Costos Unitarios por SKU
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Actualiza costos de proveedor o precios de venta sin abrir modal por cada producto.
            </p>
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Filtrar SKU o sabor..."
              value={skuSearch}
              onChange={(e) => setSkuSearch(e.target.value)}
              className="h-10 w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-8 text-xs focus:border-emerald-600 focus:bg-white focus:outline-none"
            />
            {skuSearch && (
              <button
                type="button"
                onClick={() => setSkuSearch('')}
                className="absolute right-2 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
                aria-label="Limpiar filtro de SKU"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {skuPriceError && (
          <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {skuPriceError}
          </div>
        )}

        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 font-semibold text-slate-500">
                <th className="py-2.5 pr-4">Producto · Sabor · Gramaje</th>
                <th className="px-3 py-2.5 text-right">Costo Unit. (CLP)</th>
                <th className="px-3 py-2.5 text-right">Precio Venta (CLP)</th>
                <th className="px-3 py-2.5 text-right">Margen</th>
                <th className="py-2.5 pl-3 text-right">Guardar</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredSkus.map((sku) => {
                const draft = priceDrafts[sku.id] || {
                  unitCostCLP: sku.unitCostCLP,
                  salePriceCLP: sku.salePriceCLP,
                };
                const marginPct =
                  draft.salePriceCLP > 0
                    ? ((draft.salePriceCLP - draft.unitCostCLP) * 100) / draft.salePriceCLP
                    : 0;
                const changed =
                  draft.unitCostCLP !== sku.unitCostCLP || draft.salePriceCLP !== sku.salePriceCLP;

                return (
                  <tr key={sku.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 pr-4">
                      <div className="font-medium text-slate-900">
                        {sku.brand} · {sku.name}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {sku.flavor} · {sku.weightGrams}g · <span className="font-mono">{sku.skuCode}</span>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <input
                        type="number"
                        min={0}
                        value={draft.unitCostCLP}
                        onChange={(e) =>
                          setPriceDrafts({
                            ...priceDrafts,
                            [sku.id]: { ...draft, unitCostCLP: Number(e.target.value) || 0 },
                          })
                        }
                        className="h-10 w-28 rounded-lg border border-slate-300 bg-white px-2.5 text-right font-mono text-xs tabular-nums"
                      />
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <input
                        type="number"
                        min={100}
                        value={draft.salePriceCLP}
                        onChange={(e) =>
                          setPriceDrafts({
                            ...priceDrafts,
                            [sku.id]: { ...draft, salePriceCLP: Number(e.target.value) || 100 },
                          })
                        }
                        className="h-10 w-28 rounded-lg border border-slate-300 bg-white px-2.5 text-right font-mono text-xs tabular-nums"
                      />
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right font-mono font-semibold tabular-nums ${
                        marginPct < form.targetMarginPct ? 'text-amber-700' : 'text-emerald-700'
                      }`}
                    >
                      {marginPct.toFixed(1)}%
                    </td>
                    <td className="py-2.5 pl-3 text-right">
                      <button
                        type="button"
                        disabled={!changed || savingSkuId === sku.id}
                        onClick={() => void handleSaveSKUPrices(sku.id)}
                        className="inline-flex h-10 items-center justify-center rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
                      >
                        {savedSkuId === sku.id
                          ? 'Guardado'
                          : savingSkuId === sku.id
                          ? '...'
                          : 'Aplicar'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Activación de Packs + Equipo y Accesos Google Sign-In */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="flex h-full flex-col rounded-xl border border-slate-200 bg-white p-5">
          <div className="border-b border-slate-100 pb-3">
            <h3 className="text-sm font-semibold text-slate-900">
              Activación de Packs Promocionales
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Pausa temporalmente un pack sin borrarlo para que el bot de WhatsApp deje de ofrecerlo.
            </p>
          </div>

          {allPacks.length === 0 ? (
            <p className="mt-4 text-xs text-slate-400">No hay packs registrados.</p>
          ) : (
            <ul className="mt-2 divide-y divide-slate-100 text-xs">
              {allPacks.map((pack) => (
                <li key={pack.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <div className="truncate font-medium text-slate-900">{pack.name}</div>
                    <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                      {pack.packCode} · {formatCLP(pack.salePriceCLP)} ·{' '}
                      {pack.active ? 'Activo' : 'Pausado'}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={togglingPackId === pack.id}
                    onClick={() => void handleTogglePack(pack)}
                    className={`inline-flex h-10 items-center justify-center rounded-lg border px-3 text-xs font-semibold whitespace-nowrap shrink-0 ${
                      pack.active
                        ? 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        : 'border-emerald-600 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                    }`}
                  >
                    {pack.active ? 'Pausar' : 'Activar'}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Equipo autorizado Google Sign-In */}
        <div className="flex h-full flex-col rounded-xl border border-slate-200 bg-white p-5">
          <div className="border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-emerald-600" />
              <h3 className="text-sm font-semibold text-slate-900">
                Equipo y Accesos (Google Sign-In)
              </h3>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              Autoriza el correo Gmail de tu pareja o equipo para que puedan ingresar con Google desde su PC o tablet.
            </p>
          </div>

          {user.role !== 'admin' ? (
            <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
              <div className="flex items-center gap-2 font-semibold text-slate-800">
                <ShieldCheck className="h-4 w-4 text-emerald-600" />
                <span>Sesión activa: {user.email} (Operadora)</span>
              </div>
              <p className="mt-1">
                Solo un administrador puede agregar o revocar correos autorizados.
              </p>
            </div>
          ) : (
            <div className="mt-4 space-y-4">
              <form onSubmit={handleAddMember} className="space-y-3 rounded-lg bg-slate-50 p-3.5">
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700">
                      Correo Gmail
                    </label>
                    <input
                      type="email"
                      required
                      placeholder="pareja@gmail.com"
                      value={memberEmail}
                      onChange={(e) => setMemberEmail(e.target.value)}
                      className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700">
                      Nombre
                    </label>
                    <input
                      type="text"
                      placeholder="Melivilu"
                      value={memberName}
                      onChange={(e) => setMemberName(e.target.value)}
                      className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 text-xs"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <select
                    value={memberRole}
                    onChange={(e) => setMemberRole(e.target.value as 'admin' | 'operador')}
                    className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium"
                  >
                    <option value="admin">Rol: Admin (acceso total)</option>
                    <option value="operador">Rol: Operadora (bodega y feria)</option>
                  </select>

                  <button
                    type="submit"
                    disabled={savingMember}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    <span>{savingMember ? 'Autorizando...' : 'Autorizar Gmail'}</span>
                  </button>
                </div>
              </form>

              {teamFeedback && (
                <div
                  className={`rounded-lg border px-3 py-2 text-xs ${
                    teamFeedback.type === 'ok'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-red-200 bg-red-50 text-red-700'
                  }`}
                >
                  {teamFeedback.text}
                </div>
              )}

              {loadingTeam ? (
                <p className="text-xs text-slate-400">Cargando equipo...</p>
              ) : (
                <ul className="divide-y divide-slate-100 text-xs">
                  {team.map((m) => {
                    const isSelf = m.email.toLowerCase() === user.email.toLowerCase();
                    return (
                      <li key={m.email} className="flex items-center justify-between gap-3 py-2.5">
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-slate-900">
                            {m.fullName || m.email}
                            {isSelf ? ' (Tú)' : ''}
                          </div>
                          <div className="truncate text-[11px] text-slate-500">
                            {m.email} · {m.role === 'admin' ? 'Admin' : 'Operadora'} ·{' '}
                            {m.hasSignedIn ? 'Ya ingresó' : 'Pendiente primer ingreso'}
                          </div>
                        </div>

                        {!isSelf && (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => void handleToggleMemberActive(m)}
                              className="min-h-[44px] rounded-lg border border-slate-200 px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              {m.active ? 'Pausar' : 'Activar'}
                            </button>
                            <button
                              type="button"
                              disabled={removingEmail === m.email}
                              onClick={() => void handleRemoveMember(m.email)}
                              className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-slate-200 text-slate-400 hover:text-red-600"
                              aria-label={`Revocar acceso a ${m.email}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Token de Acceso para Bot WhatsApp / Hermes (Solo Admin) */}
      {user.role === 'admin' && (
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <div className="flex items-center gap-2">
                <Bot className="h-4 w-4 text-emerald-600" />
                <h3 className="text-sm font-semibold text-slate-900">
                  Acceso API para Bot WhatsApp (Hermes)
                </h3>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                Genera un token seguro administrado por el servidor para autenticar las consultas y reservas del bot sin iniciar sesión con Google.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={rotatingBotToken || loadingBotToken}
                onClick={() => void handleRotateBotToken()}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${rotatingBotToken ? 'animate-spin' : ''}`} />
                <span>
                  {rotatingBotToken
                    ? 'Generando...'
                    : botTokenStatus?.hasDbToken
                      ? 'Rotar Token del Bot'
                      : 'Generar Token del Bot'}
                </span>
              </button>
              {botTokenStatus?.hasDbToken && (
                <button
                  type="button"
                  disabled={revokingBotToken}
                  onClick={() => void handleRevokeBotToken()}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{revokingBotToken ? 'Revocando...' : 'Revocar'}</span>
                </button>
              )}
            </div>
          </div>

          {botTokenError && (
            <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {botTokenError}
            </div>
          )}

          {revealedBotToken && (
            <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-4">
              <p className="text-xs font-semibold text-emerald-900">
                Token generado — cópialo ahora y entrégalo a Hermes (no se volverá a mostrar completo):
              </p>
              <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
                <code className="flex-1 select-all break-all rounded-md border border-emerald-200 bg-white px-3 py-2 font-mono text-xs text-slate-900">
                  {revealedBotToken}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyBotToken()}
                  className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 shrink-0"
                >
                  {copiedBotToken ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copiedBotToken ? 'Copiado' : 'Copiar token'}</span>
                </button>
              </div>
            </div>
          )}

          <div className="mt-4 grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-700 sm:grid-cols-2">
            <div>
              <div className="font-semibold text-slate-900">Estado actual en servidor</div>
              {loadingBotToken ? (
                <p className="mt-1 text-slate-400">Verificando estado...</p>
              ) : botTokenStatus?.hasDbToken ? (
                <p className="mt-1">
                  Token activo:{' '}
                  <span className="font-mono font-semibold text-emerald-700">
                    {botTokenStatus.tokenPrefix}
                  </span>
                  {botTokenStatus.updatedAt && (
                    <span className="block text-[11px] text-slate-500">
                      Actualizado: {new Date(botTokenStatus.updatedAt).toLocaleString('es-CL')}
                    </span>
                  )}
                </p>
              ) : botTokenStatus?.configuredViaEnv ? (
                <p className="mt-1 text-emerald-700 font-medium">
                  Activo mediante variable de entorno del servidor.
                </p>
              ) : (
                <p className="mt-1 text-amber-700 font-medium">
                  Sin token configurado aún. Pulsa &ldquo;Generar Token del Bot&rdquo; para habilitar a Hermes.
                </p>
              )}
            </div>

            <div>
              <div className="font-semibold text-slate-900">Endpoints autenticados por x-bot-api-key</div>
              <ul className="mt-1 space-y-0.5 font-mono text-[11px] text-slate-600">
                <li>GET /api/bot/catalog</li>
                <li>POST /api/bot/reserve</li>
                <li>POST /api/bot/orders/:id/payment-proof</li>
              </ul>
            </div>
          </div>
        </section>
      )}

      {/* Preparar Bodega para Producción (Admin) */}
      {user.role === 'admin' && (
        <section className="rounded-xl border border-amber-200 bg-white p-5">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            <h3 className="text-sm font-semibold text-slate-900">
              Preparar Bodega para Uso Real (Limpiar datos de prueba)
            </h3>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Cuando termines de probar el sistema, limpia las órdenes y ferias de demostración sin perder tu configuración ni accesos.
          </p>

          {resetFeedback && (
            <div
              className={`mt-3 rounded-lg border px-3 py-2 text-xs ${
                resetFeedback.type === 'ok'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-red-200 bg-red-50 text-red-700'
              }`}
            >
              {resetFeedback.text}
            </div>
          )}

          {confirmResetMode ? (
            <div className="mt-4 space-y-3 rounded-lg border border-red-200 bg-red-50 p-4 text-xs">
              <p className="font-semibold text-red-900">
                {confirmResetMode === 'wipe_all'
                  ? '¿Confirmas vaciar pedidos, ferias, Kardex, packs y todo el catálogo de SKUs?'
                  : '¿Confirmas eliminar todos los pedidos, sesiones de feria y movimientos de Kardex?'}
              </p>
              {confirmResetMode === 'clear_activity' && (
                <label className="flex items-center gap-2 text-red-800">
                  <input
                    type="checkbox"
                    checked={zeroStockOnReset}
                    onChange={(e) => setZeroStockOnReset(e.target.checked)}
                    className="h-4 w-4 rounded border-red-300"
                  />
                  <span>También dejar el stock físico de todos los SKUs en 0 para contar desde cero</span>
                </label>
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmResetMode(null)}
                  className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-4 font-semibold text-slate-700"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={resettingProd}
                  onClick={() => void handleResetProduction()}
                  className="min-h-[44px] rounded-lg bg-red-600 px-4 font-semibold text-white hover:bg-red-700 disabled:opacity-60"
                >
                  {resettingProd ? 'Limpiando...' : 'Sí, confirmar limpieza'}
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-4 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => {
                  setResetFeedback(null);
                  setConfirmResetMode('clear_activity');
                }}
                className="min-h-[44px] rounded-lg border border-amber-300 bg-amber-50 px-4 text-xs font-semibold text-amber-900 hover:bg-amber-100"
              >
                Limpiar pedidos, ferias y Kardex de prueba
              </button>
              <button
                type="button"
                onClick={() => {
                  setResetFeedback(null);
                  setConfirmResetMode('wipe_all');
                }}
                className="min-h-[44px] rounded-lg border border-red-200 bg-white px-4 text-xs font-semibold text-red-700 hover:bg-red-50"
              >
                Vaciar catálogo completo para partir desde cero
              </button>
            </div>
          )}
        </section>
      )}

      {/* Registro de Eventos Críticos (Solo Admin) */}
      {user.role === 'admin' && (
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex items-center gap-2">
                <Bug className="h-4 w-4 text-emerald-600" />
                <h3 className="text-sm font-semibold text-slate-900">
                  Registro de Eventos Críticos (Auth, Red y Dispositivos)
                </h3>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                Captura fallos de inicio de sesión, red y ejecución con dispositivo, usuario afectado y Stack Trace para depurar celulares como iPhone.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={loadingLogs}
                onClick={() => void loadErrorLogs()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingLogs ? 'animate-spin' : ''}`} />
                <span>Actualizar</span>
              </button>
              {errorLogs.length > 0 && (
                <button
                  type="button"
                  disabled={clearingLogs}
                  onClick={() => void handleClearErrorLogs()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{clearingLogs ? 'Limpiando...' : 'Limpiar'}</span>
                </button>
              )}
            </div>
          </div>

          <div className="mt-4 overflow-x-auto pb-1">
            <div className="inline-flex rounded-lg bg-slate-100 p-1">
              {(
                [
                  { key: 'all', label: `Todos (${errorLogs.length})` },
                  {
                    key: 'auth',
                    label: `Autenticación (${errorLogs.filter((l) => l.category === 'auth').length})`,
                  },
                  {
                    key: 'network',
                    label: `Red / API (${errorLogs.filter((l) => l.category === 'network').length})`,
                  },
                  {
                    key: 'runtime',
                    label: `Ejecución (${errorLogs.filter((l) => l.category === 'runtime').length})`,
                  },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setLogFilter(tab.key)}
                  className={`h-9 rounded-md px-3 text-xs font-medium transition-colors whitespace-nowrap tabular-nums ${
                    logFilter === tab.key
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {logsError && (
            <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {logsError}
            </div>
          )}

          {loadingLogs && errorLogs.length === 0 ? (
            <p className="mt-4 text-xs text-slate-400">Cargando eventos críticos...</p>
          ) : filteredErrorLogs.length === 0 ? (
            <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-6 text-center text-xs text-slate-500">
              No hay eventos críticos registrados en esta categoría.
            </div>
          ) : (
            <div className="mt-4 divide-y divide-slate-100 rounded-lg border border-slate-200">
              {filteredErrorLogs.map((log) => {
                const isExpanded = expandedLogId === log.id;
                const catLabel =
                  log.category === 'auth'
                    ? 'Auth'
                    : log.category === 'network'
                      ? 'Red'
                      : 'Runtime';
                return (
                  <div key={log.id} className="p-3.5 text-xs">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span
                            className={`font-mono text-[11px] font-bold uppercase tracking-wide ${
                              log.category === 'auth'
                                ? 'text-amber-700'
                                : log.category === 'network'
                                  ? 'text-red-700'
                                  : 'text-slate-700'
                            }`}
                          >
                            {catLabel}
                          </span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          {log.errorCode && (
                            <>
                              <span className="font-mono text-[11px] font-semibold text-slate-700">
                                {log.errorCode}
                              </span>
                              <span aria-hidden="true" className="text-slate-300">
                                ·
                              </span>
                            </>
                          )}
                          <span className="font-medium text-slate-800">{log.deviceType}</span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span className="font-mono text-[11px] text-slate-600">
                            {log.affectedUser || 'pre-login'}
                          </span>
                        </div>

                        <p className="font-medium text-slate-900 break-words">{log.message}</p>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                          <span>Origen: {log.source || '-'}</span>
                          {log.endpoint && <span className="font-mono">{log.endpoint}</span>}
                          <span className="font-mono tabular-nums">
                            {new Date(log.createdAt).toLocaleString('es-CL')}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => setExpandedLogId(isExpanded ? null : log.id)}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 shrink-0"
                      >
                        <span>{isExpanded ? 'Ocultar traza' : 'Ver Stack Trace'}</span>
                        {isExpanded ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>

                    {isExpanded && (
                      <div className="mt-3 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px]">
                        {log.userAgent && (
                          <div>
                            <span className="font-semibold text-slate-700">User-Agent: </span>
                            <span className="font-mono text-slate-600 break-all">{log.userAgent}</span>
                          </div>
                        )}
                        {log.pageUrl && (
                          <div>
                            <span className="font-semibold text-slate-700">URL: </span>
                            <span className="font-mono text-slate-600 break-all">{log.pageUrl}</span>
                          </div>
                        )}
                        {Object.keys(log.metadata || {}).length > 0 && (
                          <div>
                            <span className="font-semibold text-slate-700">Contexto: </span>
                            <span className="font-mono text-slate-600 break-all">
                              {JSON.stringify(log.metadata)}
                            </span>
                          </div>
                        )}
                        <div>
                          <div className="mb-1 font-semibold text-slate-700">Stack Trace:</div>
                          <pre className="max-h-48 overflow-x-auto whitespace-pre-wrap rounded-md border border-slate-200 bg-white p-2.5 font-mono text-[11px] text-slate-800">
                            {log.stackTrace || 'Sin traza de pila disponible.'}
                          </pre>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
};
