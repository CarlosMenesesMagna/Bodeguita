import type { NextFunction, Request, Response } from 'express';
import { adminAuth } from '../src/lib/firebase-admin.ts';
import { ForbiddenAccessError, getOrCreateAuthorizedUser, type AppUser } from '../src/db/users.ts';
import { verifyProvidedBotKey } from './botToken.ts';

export interface AuthenticatedRequest extends Request {
  user?: AppUser;
}

const AUTH_CACHE_TTL_MS = 60_000;
const authUserCache = new Map<string, { user: AppUser; expiresAtMs: number }>();

export function invalidateAuthCache(email?: string): void {
  if (!email) {
    authUserCache.clear();
    return;
  }
  const clean = email.trim().toLowerCase();
  for (const [uid, entry] of authUserCache.entries()) {
    if (entry.user.email.toLowerCase() === clean) {
      authUserCache.delete(uid);
    }
  }
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Sesión requerida. Inicia sesión con Google.' });
    return;
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({ error: 'Token de sesión inválido.' });
    return;
  }

  try {
    const decodedToken = await adminAuth.verifyIdToken(token);
    const email = decodedToken.email;
    if (!email) {
      res.status(403).json({ error: 'La cuenta Google debe tener un correo asociado.' });
      return;
    }

    const cached = authUserCache.get(decodedToken.uid);
    if (cached && cached.expiresAtMs > Date.now() && cached.user.email === email.trim().toLowerCase()) {
      req.user = cached.user;
      next();
      return;
    }

    const appUser = await getOrCreateAuthorizedUser(
      decodedToken.uid,
      email,
      typeof decodedToken.name === 'string' ? decodedToken.name : undefined
    );
    authUserCache.set(decodedToken.uid, {
      user: appUser,
      expiresAtMs: Date.now() + AUTH_CACHE_TTL_MS,
    });
    req.user = appUser;
    next();
  } catch (error) {
    if (error instanceof ForbiddenAccessError) {
      res.status(403).json({ error: error.message });
      return;
    }
    console.error('Error verifying Firebase ID token:', error);
    res.status(401).json({ error: 'Sesión inválida o expirada.' });
  }
}

export function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  if (!req.user || req.user.role !== 'admin') {
    res.status(403).json({ error: 'Esta acción requiere permisos de administradora.' });
    return;
  }
  next();
}

export async function requireBotOrAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const providedKey = req.headers['x-bot-api-key'];
  if (typeof providedKey === 'string' && providedKey.trim().length > 0) {
    const valid = await verifyProvidedBotKey(providedKey);
    if (valid) {
      next();
      return;
    }
    res.status(401).json({
      error: 'API Key del bot (x-bot-api-key) inválida o aún no configurada en el servidor.',
    });
    return;
  }
  await requireAuth(req, res, next);
}

