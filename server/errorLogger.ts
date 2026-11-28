import crypto from 'crypto';
import { desc, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { criticalErrorLogs } from '../src/db/schema.ts';

export type CriticalErrorCategory = 'auth' | 'network' | 'runtime';
export type CriticalErrorSeverity = 'error' | 'warning';

export interface CriticalErrorLogRecord {
  id: string;
  category: CriticalErrorCategory;
  severity: CriticalErrorSeverity;
  source: string;
  message: string;
  stackTrace: string;
  errorCode: string;
  endpoint: string;
  httpStatus: number | null;
  deviceType: string;
  userAgent: string;
  affectedUser: string;
  pageUrl: string;
  metadata: Record<string, string | number | boolean | null>;
  createdAt: string;
}

export interface CreateCriticalErrorInput {
  category?: string;
  severity?: string;
  source?: string;
  message?: string;
  stackTrace?: string;
  errorCode?: string;
  endpoint?: string;
  httpStatus?: number | null;
  deviceType?: string;
  userAgent?: string;
  affectedUser?: string;
  pageUrl?: string;
  metadata?: unknown;
}

const MAX_STORED_LOGS = 500;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 30;
const ipRateBuckets = new Map<string, { count: number; resetAtMs: number }>();

export function checkErrorLogRateLimit(ip: string): boolean {
  const key = ip || 'unknown';
  const now = Date.now();
  const bucket = ipRateBuckets.get(key);
  if (!bucket || bucket.resetAtMs <= now) {
    ipRateBuckets.set(key, { count: 1, resetAtMs: now + RATE_WINDOW_MS });
    if (ipRateBuckets.size > 2000) {
      for (const [k, v] of ipRateBuckets.entries()) {
        if (v.resetAtMs <= now) ipRateBuckets.delete(k);
      }
    }
    return true;
  }
  if (bucket.count >= RATE_MAX_REQUESTS) {
    return false;
  }
  bucket.count += 1;
  return true;
}

export function scrubSensitiveText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  let text = raw.trim();
  if (!text) return '';
  // Redact Bearer tokens, JWTs, Google API keys, and OAuth access tokens before persistence
  text = text.replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]');
  text = text.replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[JWT_REDACTED]');
  text = text.replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[API_KEY_REDACTED]');
  text = text.replace(/ya29\.[0-9A-Za-z\-_]{20,}/g, '[OAUTH_TOKEN_REDACTED]');
  if (text.length > maxLen) {
    return `${text.slice(0, maxLen - 3)}...`;
  }
  return text;
}

export function sanitizePageUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    // Strip query parameters and hash fragments so OAuth params/tokens are never saved
    return `${parsed.origin}${parsed.pathname}`.slice(0, 300);
  } catch {
    return scrubSensitiveText(trimmed.split('?')[0].split('#')[0], 300);
  }
}

export function sanitizeMetadata(raw: unknown): Record<string, string | number | boolean | null> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const clean: Record<string, string | number | boolean | null> = {};
  const entries = Object.entries(raw as Record<string, unknown>).slice(0, 15);
  for (const [k, v] of entries) {
    const key = scrubSensitiveText(k, 60);
    if (!key) continue;
    if (typeof v === 'string') {
      clean[key] = scrubSensitiveText(v, 200);
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      clean[key] = v;
    } else if (typeof v === 'boolean' || v === null) {
      clean[key] = v;
    }
  }
  return clean;
}

export function inferDeviceTypeFromUA(ua: string): string {
  const s = ua || '';
  if (/iPhone/i.test(s)) {
    if (/WhatsApp|Instagram|FBAN|FBAV|TikTok|Bytedance/i.test(s)) return 'iPhone · Navegador interno';
    if (/CriOS/i.test(s)) return 'iPhone · Chrome';
    if (!/Safari/i.test(s)) return 'iPhone · PWA / WebView';
    return 'iPhone · Safari';
  }
  if (/iPad/i.test(s)) return 'iPad · Safari';
  if (/Android/i.test(s)) return /Chrome/i.test(s) ? 'Android · Chrome' : 'Android';
  if (/Macintosh|Windows|Linux/i.test(s)) {
    if (/Edg\//i.test(s)) return 'Desktop · Edge';
    if (/Firefox/i.test(s)) return 'Desktop · Firefox';
    if (/Chrome/i.test(s)) return 'Desktop · Chrome';
    if (/Safari/i.test(s)) return 'Desktop · Safari';
    return 'Desktop';
  }
  return 'Dispositivo desconocido';
}

export function normalizeCategory(raw: unknown): CriticalErrorCategory {
  if (raw === 'auth' || raw === 'network' || raw === 'runtime') {
    return raw;
  }
  return 'runtime';
}

export function normalizeSeverity(raw: unknown): CriticalErrorSeverity {
  return raw === 'warning' ? 'warning' : 'error';
}

export function buildCriticalErrorEntry(
  input: CreateCriticalErrorInput,
  context: { headerUserAgent?: string; verifiedEmail?: string | null }
): CriticalErrorLogRecord {
  const message = scrubSensitiveText(input.message, 1000);
  if (!message) {
    throw new Error('El mensaje del evento crítico es obligatorio.');
  }

  const userAgent = scrubSensitiveText(input.userAgent || context.headerUserAgent || '', 500);
  const deviceType =
    scrubSensitiveText(input.deviceType, 120) || inferDeviceTypeFromUA(userAgent);
  const affectedUser =
    scrubSensitiveText(context.verifiedEmail || input.affectedUser || 'pre-login', 160) ||
    'pre-login';

  const parsedStatus =
    typeof input.httpStatus === 'number' &&
    Number.isInteger(input.httpStatus) &&
    input.httpStatus >= 100 &&
    input.httpStatus <= 599
      ? input.httpStatus
      : null;

  return {
    id: `err-${crypto.randomUUID()}`,
    category: normalizeCategory(input.category),
    severity: normalizeSeverity(input.severity),
    source: scrubSensitiveText(input.source || 'client', 80),
    message,
    stackTrace: scrubSensitiveText(input.stackTrace, 8000),
    errorCode: scrubSensitiveText(input.errorCode, 80),
    endpoint: scrubSensitiveText(input.endpoint, 240),
    httpStatus: parsedStatus,
    deviceType,
    userAgent,
    affectedUser,
    pageUrl: sanitizePageUrl(input.pageUrl),
    metadata: sanitizeMetadata(input.metadata),
    createdAt: new Date().toISOString(),
  };
}

export async function recordCriticalError(
  input: CreateCriticalErrorInput,
  context: { headerUserAgent?: string; verifiedEmail?: string | null } = {}
): Promise<CriticalErrorLogRecord> {
  const entry = buildCriticalErrorEntry(input, context);

  console.warn(
    `[CriticalErrorLog] category=${entry.category} source=${entry.source} code=${entry.errorCode || '-'} status=${entry.httpStatus ?? '-'} device="${entry.deviceType}" user="${entry.affectedUser}" msg="${entry.message.slice(0, 160)}"`
  );

  await db.insert(criticalErrorLogs).values({
    id: entry.id,
    category: entry.category,
    severity: entry.severity,
    source: entry.source,
    message: entry.message,
    stackTrace: entry.stackTrace,
    errorCode: entry.errorCode,
    endpoint: entry.endpoint,
    httpStatus: entry.httpStatus,
    deviceType: entry.deviceType,
    userAgent: entry.userAgent,
    affectedUser: entry.affectedUser,
    pageUrl: entry.pageUrl,
    metadata: entry.metadata,
    createdAt: entry.createdAt,
  });

  // Retain at most MAX_STORED_LOGS newest rows so diagnostic logs stay bounded
  const excess = await db
    .select({ id: criticalErrorLogs.id })
    .from(criticalErrorLogs)
    .orderBy(desc(criticalErrorLogs.createdAt))
    .offset(MAX_STORED_LOGS);

  if (excess.length > 0) {
    await db
      .delete(criticalErrorLogs)
      .where(inArray(criticalErrorLogs.id, excess.map((r) => r.id)));
  }

  return entry;
}

export async function listCriticalErrorLogs(options?: {
  category?: string;
  limit?: number;
}): Promise<CriticalErrorLogRecord[]> {
  const limit = Math.min(200, Math.max(1, Number(options?.limit) || 100));
  const category =
    options?.category === 'auth' ||
    options?.category === 'network' ||
    options?.category === 'runtime'
      ? options.category
      : null;

  const rows = category
    ? await db
        .select()
        .from(criticalErrorLogs)
        .where(eq(criticalErrorLogs.category, category))
        .orderBy(desc(criticalErrorLogs.createdAt))
        .limit(limit)
    : await db
        .select()
        .from(criticalErrorLogs)
        .orderBy(desc(criticalErrorLogs.createdAt))
        .limit(limit);

  return rows.map((r) => ({
    id: r.id,
    category: normalizeCategory(r.category),
    severity: normalizeSeverity(r.severity),
    source: r.source,
    message: r.message,
    stackTrace: r.stackTrace,
    errorCode: r.errorCode,
    endpoint: r.endpoint,
    httpStatus: r.httpStatus ?? null,
    deviceType: r.deviceType,
    userAgent: r.userAgent,
    affectedUser: r.affectedUser,
    pageUrl: r.pageUrl,
    metadata: r.metadata || {},
    createdAt: r.createdAt,
  }));
}

export async function clearCriticalErrorLogs(): Promise<void> {
  await db.delete(criticalErrorLogs);
}
