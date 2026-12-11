import { auth } from './firebase';
import type { CriticalErrorCategory, CriticalErrorSeverity } from '../types';

export interface ReportCriticalErrorInput {
  category: CriticalErrorCategory;
  severity?: CriticalErrorSeverity;
  source: string;
  message: string;
  error?: unknown;
  stackTrace?: string;
  errorCode?: string;
  endpoint?: string;
  httpStatus?: number | null;
  affectedUser?: string;
  metadata?: Record<string, string | number | boolean | null>;
}

const DEDUPE_WINDOW_MS = 5000;
const recentFingerprints = new Map<string, number>();
let globalListenersInstalled = false;

export function detectClientDeviceType(): string {
  if (typeof navigator === 'undefined') return 'Desconocido';
  const ua = navigator.userAgent || '';
  const isStandalone =
    Boolean((navigator as { standalone?: boolean }).standalone) ||
    (typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(display-mode: standalone)').matches));

  const isIPad =
    /iPad/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isIPhone = /iPhone|iPod/i.test(ua);

  if (isIPhone || isIPad) {
    const hw = isIPhone ? 'iPhone' : 'iPad';
    if (/WhatsApp/i.test(ua)) return `${hw} · WhatsApp Browser`;
    if (/Instagram/i.test(ua)) return `${hw} · Instagram Browser`;
    if (/FBAN|FBAV/i.test(ua)) return `${hw} · Facebook Browser`;
    if (/TikTok|Bytedance|Musical/i.test(ua)) return `${hw} · TikTok Browser`;
    if (isStandalone) return `${hw} · PWA Instalada`;
    if (/CriOS/i.test(ua)) return `${hw} · Chrome`;
    if (/FxiOS/i.test(ua)) return `${hw} · Firefox`;
    if (/EdgiOS/i.test(ua)) return `${hw} · Edge`;
    if (!/Safari/i.test(ua)) return `${hw} · WebView interno`;
    return `${hw} · Safari`;
  }

  if (/Android/i.test(ua)) {
    if (/WhatsApp|Instagram|FBAN|FBAV|TikTok/i.test(ua)) return 'Android · Navegador interno';
    if (isStandalone) return 'Android · PWA Instalada';
    if (/Chrome/i.test(ua)) return 'Android · Chrome';
    return 'Android';
  }

  if (/Edg\//i.test(ua)) return 'Desktop · Edge';
  if (/Firefox/i.test(ua)) return 'Desktop · Firefox';
  if (/Chrome/i.test(ua)) return 'Desktop · Chrome';
  if (/Safari/i.test(ua)) return 'Desktop · Safari';
  return 'Desktop';
}

function extractStackTrace(err: unknown, fallbackLabel: string): string {
  if (err instanceof Error && typeof err.stack === 'string' && err.stack.trim()) {
    return err.stack;
  }
  if (
    err &&
    typeof err === 'object' &&
    'stack' in err &&
    typeof (err as { stack?: unknown }).stack === 'string'
  ) {
    return String((err as { stack: string }).stack);
  }
  const synthetic = new Error(fallbackLabel);
  return synthetic.stack || '';
}

function getCleanPageUrl(): string {
  if (typeof window === 'undefined') return '';
  return `${window.location.origin}${window.location.pathname}`;
}

export async function reportCriticalError(input: ReportCriticalErrorInput): Promise<void> {
  if (typeof window === 'undefined') return;
  const cleanMessage = (input.message || '').trim();
  if (!cleanMessage) return;

  const fingerprint = `${input.category}|${input.source}|${input.errorCode || ''}|${input.endpoint || ''}|${cleanMessage.slice(0, 120)}`;
  const now = Date.now();
  const lastSeen = recentFingerprints.get(fingerprint);
  if (lastSeen && now - lastSeen < DEDUPE_WINDOW_MS) {
    return;
  }
  recentFingerprints.set(fingerprint, now);
  if (recentFingerprints.size > 100) {
    for (const [k, ts] of recentFingerprints.entries()) {
      if (now - ts >= DEDUPE_WINDOW_MS) recentFingerprints.delete(k);
    }
  }

  const stackTrace = input.stackTrace || extractStackTrace(input.error, cleanMessage);
  const affectedUser =
    input.affectedUser || auth.currentUser?.email || auth.currentUser?.uid || 'pre-login';

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'MeliviluPWA',
  };

  try {
    if (auth.currentUser) {
      const token = await auth.currentUser.getIdToken().catch(() => null);
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    }
  } catch {
    // Never block error logging if reading Firebase token fails
  }

  try {
    await fetch('/api/v1/error-logs', {
      method: 'POST',
      headers,
      keepalive: true,
      body: JSON.stringify({
        category: input.category,
        severity: input.severity || 'error',
        source: input.source,
        message: cleanMessage,
        stackTrace,
        errorCode: input.errorCode || '',
        endpoint: input.endpoint || '',
        httpStatus: input.httpStatus ?? null,
        deviceType: detectClientDeviceType(),
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
        affectedUser,
        pageUrl: getCleanPageUrl(),
        metadata: input.metadata || {},
      }),
    });
  } catch {
    // Swallow logging network failures to avoid cascading crashes
  }
}

function isIgnorableRuntimeNoise(msg: string, detail?: unknown, filename?: string): boolean {
  const lower = msg.toLowerCase();
  if (
    lower === 'resizeobserver loop limit exceeded' ||
    lower === 'resizeobserver loop completed with undelivered notifications.' ||
    lower === 'script error.' ||
    lower.includes('aborterror') ||
    lower.includes('websocket closed without opened')
  ) {
    return true;
  }
  const stack =
    detail && typeof detail === 'object' && 'stack' in detail
      ? String((detail as { stack?: unknown }).stack || '')
      : '';
  if (
    (filename && filename.includes('@vite/client')) ||
    stack.includes('@vite/client')
  ) {
    return true;
  }
  return false;
}

export function installGlobalErrorListeners(): void {
  if (typeof window === 'undefined' || globalListenersInstalled) return;
  globalListenersInstalled = true;

  window.addEventListener('error', (event) => {
    const msg = event.message || 'Error inesperado de ejecución';
    if (isIgnorableRuntimeNoise(msg, event.error, event.filename)) {
      return;
    }
    void reportCriticalError({
      category: 'runtime',
      source: 'window.onerror',
      message: msg,
      error: event.error,
      errorCode: 'UNCAUGHT_ERROR',
      metadata: {
        filename: event.filename ? event.filename.split('?')[0] : '',
        lineno: event.lineno || 0,
        colno: event.colno || 0,
      },
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const msg =
      reason instanceof Error
        ? reason.message
        : typeof reason === 'string'
          ? reason
          : 'Promesa rechazada sin capturar';

    if (!msg) return;
    if (isIgnorableRuntimeNoise(msg, reason)) {
      if (msg.toLowerCase().includes('websocket closed without opened')) {
        event.preventDefault();
      }
      return;
    }

    const isNetwork =
      msg.includes('Failed to fetch') ||
      msg.includes('NetworkError') ||
      msg.includes('Load failed');

    void reportCriticalError({
      category: isNetwork ? 'network' : 'runtime',
      source: 'unhandledrejection',
      message: msg,
      error: reason,
      errorCode: isNetwork ? 'UNHANDLED_NETWORK_REJECTION' : 'UNHANDLED_REJECTION',
    });
  });
}
