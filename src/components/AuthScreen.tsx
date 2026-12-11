import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  GoogleAuthProvider,
  signInWithCredential,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Copy,
  ShieldCheck,
  Smartphone,
  Store,
} from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api';
import { reportCriticalError } from '../lib/errorLogger';
import { auth, googleAuthProvider, googleOAuthClientId } from '../lib/firebase';
import type { AuthUser } from '../types';

interface GoogleAccountsId {
  initialize: (config: {
    client_id: string;
    callback: (response: { credential?: string }) => void | Promise<void>;
    auto_select?: boolean;
    itp_support?: boolean;
    use_fedcm_for_button?: boolean;
    use_fedcm_for_prompt?: boolean;
  }) => void;
  disableAutoSelect?: () => void;
  renderButton: (
    parent: HTMLElement,
    options: {
      type?: 'standard' | 'icon';
      theme?: 'outline' | 'filled_blue' | 'filled_black';
      size?: 'large' | 'medium' | 'small';
      text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin';
      shape?: 'rectangular' | 'pill' | 'circle' | 'square';
      logo_alignment?: 'left' | 'center';
      width?: number;
      locale?: string;
    }
  ) => void;
}

interface GoogleTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface GoogleTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

interface GoogleAccountsOAuth2 {
  initTokenClient: (config: {
    client_id: string;
    scope: string;
    prompt?: string;
    callback: (response: GoogleTokenResponse) => void | Promise<void>;
    error_callback?: (error: { type?: string; message?: string }) => void;
  }) => GoogleTokenClient;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: GoogleAccountsId;
        oauth2?: GoogleAccountsOAuth2;
      };
    };
  }
}

interface AuthScreenProps {
  externalError?: string | null;
  onAuthenticated: (user: AuthUser) => void;
}

function isGsiLoaded(): boolean {
  return Boolean(window.google?.accounts?.id && window.google?.accounts?.oauth2);
}

function canUseFedCm(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    // Host iframes (such as preview containers) do not delegate identity-credentials-get
    if (window.self !== window.top) return false;
    if (!('IdentityCredential' in window)) return false;

    const docAny = document as Document & {
      permissionsPolicy?: { allowsFeature?: (name: string) => boolean };
      featurePolicy?: { allowsFeature?: (name: string) => boolean };
    };
    const policy = docAny.permissionsPolicy ?? docAny.featurePolicy;
    if (policy?.allowsFeature) {
      return Boolean(policy.allowsFeature('identity-credentials-get'));
    }
    return true;
  } catch {
    return false;
  }
}

function loadGoogleIdentityScript(forceReload = false): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (isGsiLoaded()) return Promise.resolve(true);

  const existing = document.querySelector<HTMLScriptElement>('script[data-gsi-client="true"]');
  if (existing && forceReload) {
    existing.remove();
  } else if (existing) {
    return new Promise((resolve) => {
      if (isGsiLoaded()) {
        resolve(true);
        return;
      }
      const timer = window.setTimeout(() => resolve(isGsiLoaded()), 10000);
      existing.addEventListener(
        'load',
        () => {
          window.clearTimeout(timer);
          resolve(isGsiLoaded());
        },
        { once: true }
      );
      existing.addEventListener(
        'error',
        () => {
          window.clearTimeout(timer);
          resolve(false);
        },
        { once: true }
      );
    });
  }

  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.dataset.gsiClient = 'true';
    const timer = window.setTimeout(() => resolve(isGsiLoaded()), 10000);
    script.onload = () => {
      window.clearTimeout(timer);
      resolve(isGsiLoaded());
    };
    script.onerror = () => {
      window.clearTimeout(timer);
      resolve(false);
    };
    document.head.appendChild(script);
  });
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  externalError,
  onAuthenticated,
}) => {
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [gsiStatus, setGsiStatus] = useState<'loading' | 'ready' | 'error'>(
    googleOAuthClientId ? 'loading' : 'error'
  );
  const [gsiAttempt, setGsiAttempt] = useState(0);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const gsiContainerRef = useRef<HTMLDivElement | null>(null);
  const tokenClientRef = useRef<GoogleTokenClient | null>(null);

  const deviceInfo = useMemo(() => {
    if (typeof navigator === 'undefined') {
      return { isIOS: false, isStandalonePWA: false, isInAppBrowser: false };
    }
    const ua = navigator.userAgent || '';
    const isIOS =
      /iPad|iPhone|iPod/.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isStandalonePWA =
      Boolean((navigator as { standalone?: boolean }).standalone) ||
      (typeof window !== 'undefined' &&
        Boolean(window.matchMedia?.('(display-mode: standalone)').matches));
    const isInAppBrowser =
      /WhatsApp|Instagram|FBAN|FBAV|Line\/|Bytedance|TikTok|Musical/i.test(ua) ||
      (isIOS && !isStandalonePWA && !/Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua));
    const fedCmSupported = canUseFedCm();
    return { isIOS, isStandalonePWA, isInAppBrowser, fedCmSupported };
  }, []);

  const completeFirebaseSignIn = useCallback(
    async (credential: ReturnType<typeof GoogleAuthProvider.credential>) => {
      setError(null);
      setLoading(true);
      let attemptedEmail: string | undefined;
      try {
        const userCred = await signInWithCredential(auth, credential);
        attemptedEmail = userCred.user.email || userCred.user.uid;
        const token = await userCred.user.getIdToken();
        setAuthToken(token);
        const res = await apiRequest<{ user: AuthUser }>('/api/auth/me');
        onAuthenticated(res.user);
      } catch (err) {
        const raw = err instanceof Error ? err.message : 'No se pudo completar el acceso con Google.';
        const code =
          err && typeof err === 'object' && 'code' in err
            ? String((err as { code?: unknown }).code || '')
            : '';
        void reportCriticalError({
          category: 'auth',
          source: 'AuthScreen.completeFirebaseSignIn',
          message: raw,
          error: err,
          errorCode: code || 'FIREBASE_SIGNIN_FAILED',
          endpoint: 'POST /api/auth/me',
          affectedUser: attemptedEmail || 'pre-login',
          metadata: {
            isIOS: deviceInfo.isIOS,
            isStandalonePWA: deviceInfo.isStandalonePWA,
            isInAppBrowser: deviceInfo.isInAppBrowser,
          },
        });
        await signOut(auth).catch(() => undefined);
        window.google?.accounts?.id?.disableAutoSelect?.();
        setAuthToken(null);
        setError(raw);
      } finally {
        setLoading(false);
      }
    },
    [deviceInfo.isIOS, deviceInfo.isInAppBrowser, deviceInfo.isStandalonePWA, onAuthenticated]
  );

  const handleGsiCredential = useCallback(
    async (response: { credential?: string }) => {
      if (!response?.credential) {
        const msg = 'Google no devolvió credenciales válidas. Intenta nuevamente.';
        void reportCriticalError({
          category: 'auth',
          source: 'AuthScreen.GSI',
          message: msg,
          errorCode: 'GSI_MISSING_CREDENTIAL',
        });
        setError(msg);
        return;
      }
      const credential = GoogleAuthProvider.credential(response.credential);
      await completeFirebaseSignIn(credential);
    },
    [completeFirebaseSignIn]
  );

  const handleOAuthTokenResponse = useCallback(
    async (response: GoogleTokenResponse) => {
      if (response.error) {
        const msg =
          response.error === 'access_denied'
            ? 'Se canceló la selección de cuenta en Google.'
            : response.error_description || 'No se pudo validar la cuenta de Google.';
        void reportCriticalError({
          category: 'auth',
          severity: response.error === 'access_denied' ? 'warning' : 'error',
          source: 'AuthScreen.OAuthTokenClient',
          message: msg,
          errorCode: `OAUTH_${response.error.toUpperCase()}`,
          metadata: {
            isIOS: deviceInfo.isIOS,
            isStandalonePWA: deviceInfo.isStandalonePWA,
          },
        });
        setError(msg);
        return;
      }
      if (!response.access_token) {
        const msg = 'Google no devolvió autorización válida. Intenta nuevamente.';
        void reportCriticalError({
          category: 'auth',
          source: 'AuthScreen.OAuthTokenClient',
          message: msg,
          errorCode: 'OAUTH_MISSING_ACCESS_TOKEN',
        });
        setError(msg);
        return;
      }
      const credential = GoogleAuthProvider.credential(null, response.access_token);
      await completeFirebaseSignIn(credential);
    },
    [completeFirebaseSignIn, deviceInfo.isIOS, deviceInfo.isStandalonePWA]
  );

  useEffect(() => {
    if (!googleOAuthClientId || deviceInfo.isInAppBrowser) return;
    let cancelled = false;
    setGsiStatus(isGsiLoaded() ? 'ready' : 'loading');

    void loadGoogleIdentityScript(gsiAttempt > 0).then((ok) => {
      if (cancelled) return;
      if (!ok || !window.google?.accounts?.id || !window.google?.accounts?.oauth2) {
        setGsiStatus('error');
        void reportCriticalError({
          category: 'auth',
          source: 'AuthScreen.GSILoader',
          message: 'No se pudo cargar Google Identity Services (accounts.google.com/gsi/client).',
          errorCode: 'GSI_SCRIPT_LOAD_FAILED',
          metadata: {
            attempt: gsiAttempt,
            isIOS: deviceInfo.isIOS,
            isStandalonePWA: deviceInfo.isStandalonePWA,
            online: typeof navigator !== 'undefined' ? navigator.onLine : true,
          },
        });
        return;
      }
      try {
        if (deviceInfo.fedCmSupported && window.google.accounts.id) {
          window.google.accounts.id.disableAutoSelect?.();
          window.google.accounts.id.initialize({
            client_id: googleOAuthClientId,
            callback: (resp) => void handleGsiCredential(resp),
            auto_select: false,
            itp_support: true,
            use_fedcm_for_button: true,
            use_fedcm_for_prompt: false,
          });

          if (gsiContainerRef.current) {
            gsiContainerRef.current.innerHTML = '';
            const width = Math.min(360, Math.max(240, gsiContainerRef.current.clientWidth || 320));
            window.google.accounts.id.renderButton(gsiContainerRef.current, {
              type: 'standard',
              theme: 'outline',
              size: 'large',
              text: 'continue_with',
              shape: 'rectangular',
              logo_alignment: 'left',
              locale: 'es',
              width,
            });
          }
        }

        tokenClientRef.current = window.google.accounts.oauth2.initTokenClient({
          client_id: googleOAuthClientId,
          scope: 'openid email profile',
          prompt: 'select_account',
          callback: (resp) => void handleOAuthTokenResponse(resp),
          error_callback: (err) => {
            const errType = err?.type || 'unknown';
            const msg =
              errType === 'popup_closed'
                ? 'Cerraste la ventana de Google antes de elegir una cuenta.'
                : errType === 'popup_failed_to_open'
                  ? 'El navegador bloqueó la ventana de Google. Permite ventanas emergentes o usa el botón superior de Google.'
                  : 'No se pudo abrir el selector de cuentas de Google. Intenta nuevamente.';
            void reportCriticalError({
              category: 'auth',
              severity: errType === 'popup_closed' ? 'warning' : 'error',
              source: 'AuthScreen.OAuthTokenClient',
              message: err?.message ? `${msg} (${err.message})` : msg,
              errorCode: `GIS_${errType.toUpperCase()}`,
              metadata: {
                isIOS: deviceInfo.isIOS,
                isStandalonePWA: deviceInfo.isStandalonePWA,
              },
            });
            setError(msg);
          },
        });

        setGsiStatus('ready');
      } catch (err) {
        setGsiStatus('error');
        void reportCriticalError({
          category: 'auth',
          source: 'AuthScreen.GSIInit',
          message: err instanceof Error ? err.message : 'Error inicializando Google Identity Services.',
          error: err,
          errorCode: 'GSI_INIT_EXCEPTION',
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    deviceInfo.fedCmSupported,
    deviceInfo.isIOS,
    deviceInfo.isInAppBrowser,
    deviceInfo.isStandalonePWA,
    gsiAttempt,
    handleGsiCredential,
    handleOAuthTokenResponse,
  ]);

  const handleSelectAccountGoogleLogin = () => {
    setError(null);
    if (!tokenClientRef.current) {
      setError('El selector de Google aún está cargando. Espera un segundo o recarga la página.');
      return;
    }
    try {
      tokenClientRef.current.requestAccessToken({ prompt: 'select_account' });
    } catch (err) {
      void reportCriticalError({
        category: 'auth',
        source: 'AuthScreen.SelectAccount',
        message: err instanceof Error ? err.message : 'Fallo abriendo requestAccessToken.',
        error: err,
        errorCode: 'GIS_REQUEST_ACCESS_TOKEN_FAILED',
      });
      setError('No se pudo abrir el selector de cuentas. Recarga la página e intenta de nuevo.');
    }
  };

  // Solo para navegadores de escritorio/Android si accounts.google.com/gsi/client está bloqueado.
  // En iOS nunca se llama porque firebaseapp.com/__/auth/handler falla por Storage Partitioning.
  const handleDesktopPopupFallback = async () => {
    if (deviceInfo.isIOS) {
      setGsiAttempt((n) => n + 1);
      return;
    }
    setError(null);
    setLoading(true);
    let attemptedEmail: string | undefined;
    try {
      const cred = await signInWithPopup(auth, googleAuthProvider);
      attemptedEmail = cred.user.email || cred.user.uid;
      const token = await cred.user.getIdToken();
      setAuthToken(token);
      const res = await apiRequest<{ user: AuthUser }>('/api/auth/me');
      onAuthenticated(res.user);
    } catch (err) {
      await signOut(auth).catch(() => undefined);
      setAuthToken(null);
      const raw = err instanceof Error ? err.message : 'No se pudo iniciar sesión con Google.';
      void reportCriticalError({
        category: 'auth',
        source: 'AuthScreen.PopupFallback',
        message: raw,
        error: err,
        errorCode: 'POPUP_FALLBACK_FAILED',
        affectedUser: attemptedEmail || 'pre-login',
      });
      if (raw.includes('popup-closed-by-user')) {
        setError('Cerraste la ventana de Google antes de completar el ingreso.');
      } else if (raw.includes('popup-blocked')) {
        setError('El navegador bloqueó la ventana emergente de Google. Permite ventanas emergentes.');
      } else {
        setError(raw);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2500);
    } catch {
      // ignore
    }
  };

  const activeError = error || externalError;
  const gsiReady = gsiStatus === 'ready';

  return (
    <div className="flex min-h-screen flex-col justify-center bg-slate-50 px-4 py-12 sm:px-6 lg:px-8">
      <div className="mx-auto w-full max-w-md">
        <div className="mb-8">
          <p className="text-xs font-semibold tracking-wide text-emerald-700">
            La Bodeguita de la Melivilu · Operación Multicanal
          </p>
          <h1 className="mt-2 font-display text-2xl font-bold tracking-tight text-slate-900">
            Ingreso a Bodega e Inventario
          </h1>
          <p className="mt-2 text-sm text-slate-600">
            Control único de stock para ventas Online (TikTok, Instagram, WhatsApp) y Feria Libre de Colina.
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8">
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
              <div className="flex items-center gap-2">
                <Smartphone className="h-4 w-4 text-emerald-600 shrink-0" />
                <span>Listo para PC y Tablet</span>
              </div>
              <div className="flex items-center gap-2">
                <Store className="h-4 w-4 text-emerald-600 shrink-0" />
                <span>Stock en la nube</span>
              </div>
            </div>

            {deviceInfo.isInAppBrowser && (
              <div className="space-y-2.5 rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 text-amber-600 shrink-0" />
                  <div>
                    <p className="font-semibold">Abriste el enlace dentro de una app (WhatsApp/Instagram)</p>
                    <p className="mt-1 text-amber-800">
                      Los navegadores internos bloquean el inicio de sesión con Google. Toca el menú{' '}
                      <strong>•••</strong> o <strong>Compartir</strong> y elige{' '}
                      <strong>«Abrir en Safari»</strong> (iPhone) o <strong>«Abrir en Chrome»</strong>.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopyLink()}
                  className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 text-xs font-semibold text-amber-900 hover:bg-amber-100/50"
                >
                  {copiedUrl ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-700" />
                      <span>Enlace copiado — pégalo en Safari</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copiar enlace para abrir en Safari</span>
                    </>
                  )}
                </button>
              </div>
            )}

            {activeError && (
              <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
                {activeError}
              </div>
            )}

            {/* Acceso directo de Google Identity Services (no redirige a firebaseapp.com) */}
            {googleOAuthClientId && !deviceInfo.isInAppBrowser && (
              <div className="space-y-3">
                {deviceInfo.fedCmSupported && (
                  <>
                    <div
                      ref={gsiContainerRef}
                      className={`flex min-h-[44px] w-full items-center justify-center ${
                        loading ? 'pointer-events-none opacity-60' : ''
                      } ${!gsiReady ? 'hidden' : ''}`}
                    />

                    {gsiReady && (
                      <div className="relative flex items-center py-0.5">
                        <div className="grow border-t border-slate-200" />
                        <span className="mx-3 shrink-0 text-[11px] text-slate-400">
                          ¿quieres usar otro correo?
                        </span>
                        <div className="grow border-t border-slate-200" />
                      </div>
                    )}
                  </>
                )}

                {gsiStatus === 'error' ? (
                  <div className="space-y-2">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => setGsiAttempt((n) => n + 1)}
                      className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-3 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                    >
                      <span>Reintentar conexión con Google</span>
                      <ArrowRight className="h-4 w-4 shrink-0" />
                    </button>
                    {!deviceInfo.isIOS && (
                      <button
                        type="button"
                        disabled={loading}
                        onClick={() => void handleDesktopPopupFallback()}
                        className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                      >
                        <span>Usar ventana clásica de Google</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={loading || !gsiReady}
                    onClick={handleSelectAccountGoogleLogin}
                    className={
                      deviceInfo.fedCmSupported
                        ? 'flex min-h-[48px] w-full items-center justify-center gap-2.5 rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-60'
                        : 'flex min-h-[48px] w-full items-center justify-center gap-2.5 rounded-lg bg-emerald-600 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-60'
                    }
                  >
                    <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                      <path
                        fill="currentColor"
                        d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27c3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10c5.35 0 9.25-3.67 9.25-9.09c0-1.15-.15-1.81-.15-1.81Z"
                      />
                    </svg>
                    <span>
                      {loading
                        ? 'Verificando cuenta...'
                        : gsiStatus === 'loading'
                          ? 'Cargando selector de Google...'
                          : deviceInfo.fedCmSupported
                            ? 'Elegir o cambiar cuenta de Google'
                            : 'Continuar con Google'}
                    </span>
                    <ArrowRight className="h-4 w-4 shrink-0" />
                  </button>
                )}
              </div>
            )}

            {!googleOAuthClientId && !deviceInfo.isInAppBrowser && (
              <button
                type="button"
                disabled={loading}
                onClick={() => void handleDesktopPopupFallback()}
                className="flex min-h-[48px] w-full items-center justify-center gap-3 rounded-lg bg-emerald-600 px-4 py-3 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                <span>{loading ? 'Verificando cuenta...' : 'Continuar con Google'}</span>
                <ArrowRight className="h-4 w-4 shrink-0" />
              </button>
            )}

            {deviceInfo.isIOS && !deviceInfo.isInAppBrowser && (
              <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-600">
                <p>
                  <strong className="text-slate-800">Cambio de cuenta en iPhone:</strong> toca{' '}
                  <strong>«Elegir o cambiar cuenta de Google»</strong> para seleccionar el correo de la
                  bodeguita u otra cuenta en el mismo teléfono.
                </p>
                {deviceInfo.isStandalonePWA && (
                  <p className="text-slate-500">
                    Si tu pantalla bloquea la ventana dentro de la app instalada, copia el enlace y ábrelo
                    directamente en Safari.
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => void handleCopyLink()}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                >
                  {copiedUrl ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-700" />
                      <span>Enlace copiado</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copiar enlace</span>
                    </>
                  )}
                </button>
              </div>
            )}

            <div className="flex items-start gap-2 pt-2 text-xs text-slate-500">
              <ShieldCheck className="mt-0.5 h-4 w-4 text-emerald-600 shrink-0" />
              <p>
                Solo cuentas autorizadas por la administradora pueden ver o modificar el inventario. El primer ingreso habilita la cuenta principal.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
