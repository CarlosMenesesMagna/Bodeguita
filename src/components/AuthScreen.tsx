import React, { useState } from 'react';
import { signInWithPopup, signOut } from 'firebase/auth';
import { ArrowRight, ShieldCheck, Smartphone, Store } from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api';
import { auth, googleAuthProvider } from '../lib/firebase';
import type { AuthUser } from '../types';

interface AuthScreenProps {
  externalError?: string | null;
  onAuthenticated: (user: AuthUser) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  externalError,
  onAuthenticated,
}) => {
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleGoogleLogin = async () => {
    setError(null);
    setLoading(true);
    try {
      const cred = await signInWithPopup(auth, googleAuthProvider);
      const token = await cred.user.getIdToken();
      setAuthToken(token);
      const res = await apiRequest<{ user: AuthUser }>('/api/auth/me');
      onAuthenticated(res.user);
    } catch (err) {
      await signOut(auth).catch(() => undefined);
      setAuthToken(null);
      const raw = err instanceof Error ? err.message : 'No se pudo iniciar sesión con Google.';
      if (raw.includes('popup-closed-by-user')) {
        setError('Cerraste la ventana de Google antes de completar el ingreso.');
      } else if (raw.includes('popup-blocked')) {
        setError('El navegador bloqueó la ventana emergente de Google. Permite ventanas emergentes e intenta nuevamente.');
      } else {
        setError(raw);
      }
    } finally {
      setLoading(false);
    }
  };

  const activeError = error || externalError;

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

            {activeError && (
              <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
                {activeError}
              </div>
            )}

            <button
              type="button"
              disabled={loading}
              onClick={() => void handleGoogleLogin()}
              className="flex min-h-[48px] w-full items-center justify-center gap-3 rounded-lg bg-emerald-600 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
            >
              <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="currentColor"
                  d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27c3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10c5.35 0 9.25-3.67 9.25-9.09c0-1.15-.15-1.81-.15-1.81Z"
                />
              </svg>
              <span>{loading ? 'Verificando cuenta...' : 'Continuar con Google'}</span>
              <ArrowRight className="h-4 w-4 shrink-0" />
            </button>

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
