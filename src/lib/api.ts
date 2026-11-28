import { reportCriticalError } from './errorLogger';
import { auth } from './firebase';

let inMemoryToken: string | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { timeoutMs?: number } = {}
): Promise<T> {
  const { timeoutMs = 20_000, ...fetchOptions } = options;
  const headers = new Headers(fetchOptions.headers);
  if (!headers.has('Content-Type') && fetchOptions.body) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Requested-With', 'MeliviluPWA');

  let token = inMemoryToken;
  if (auth.currentUser) {
    token = await auth.currentUser.getIdToken();
    inMemoryToken = token;
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const method = (fetchOptions.method || 'GET').toUpperCase();

  try {
    const res = await fetch(path, {
      ...fetchOptions,
      headers,
      credentials: 'include',
      signal: fetchOptions.signal ?? controller.signal,
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const errMessage = (data as { error?: string }).error || `Error HTTP ${res.status}`;
      const apiErr = new ApiError(errMessage, res.status);

      if (path !== '/api/v1/error-logs' && (res.status === 401 || res.status === 403 || res.status >= 500)) {
        const isAuthIssue = res.status === 401 || res.status === 403 || path.startsWith('/api/auth');
        void reportCriticalError({
          category: isAuthIssue ? 'auth' : 'network',
          severity: res.status >= 500 ? 'error' : 'warning',
          source: 'apiRequest',
          message: errMessage,
          error: apiErr,
          errorCode: `HTTP_${res.status}`,
          endpoint: `${method} ${path}`,
          httpStatus: res.status,
          metadata: { method, online: typeof navigator !== 'undefined' ? navigator.onLine : true },
        });
      }

      throw apiErr;
    }
    return data as T;
  } catch (err) {
    if (err instanceof ApiError) {
      throw err;
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      const timeoutErr = new Error(
        'La conexión tardó demasiado. Verifica tu internet e intenta nuevamente.'
      );
      if (path !== '/api/v1/error-logs') {
        void reportCriticalError({
          category: 'network',
          source: 'apiRequest',
          message: `Timeout (${timeoutMs}ms) en ${method} ${path}`,
          error: timeoutErr,
          errorCode: 'NETWORK_TIMEOUT',
          endpoint: `${method} ${path}`,
          metadata: { timeoutMs, online: typeof navigator !== 'undefined' ? navigator.onLine : true },
        });
      }
      throw timeoutErr;
    }
    if (path !== '/api/v1/error-logs') {
      const msg = err instanceof Error ? err.message : 'Fallo de conexión de red';
      void reportCriticalError({
        category: 'network',
        source: 'apiRequest',
        message: msg,
        error: err,
        errorCode: 'NETWORK_FAILURE',
        endpoint: `${method} ${path}`,
        metadata: { online: typeof navigator !== 'undefined' ? navigator.onLine : true },
      });
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
