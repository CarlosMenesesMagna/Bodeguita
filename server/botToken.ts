import crypto from 'crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { botApiTokens } from '../src/db/schema.ts';

export interface BotTokenStatus {
  configuredViaEnv: boolean;
  hasDbToken: boolean;
  label: string;
  tokenPrefix: string;
  createdBy: string;
  updatedAt: string | null;
}

const TOKEN_CACHE_TTL_MS = 30_000;
let cachedDbHash: { hash: string | null; expiresAtMs: number } | null = null;

export function invalidateBotTokenCache(): void {
  cachedDbHash = null;
}

export function hashBotToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken.trim(), 'utf8').digest('hex');
}

export function maskBotToken(rawToken: string): string {
  const clean = rawToken.trim();
  if (clean.length <= 12) {
    return `${clean.slice(0, 4)}...`;
  }
  return `${clean.slice(0, 11)}...${clean.slice(-4)}`;
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function getActiveDbTokenHash(): Promise<string | null> {
  if (cachedDbHash && cachedDbHash.expiresAtMs > Date.now()) {
    return cachedDbHash.hash;
  }
  try {
    const [row] = await db
      .select({ tokenHash: botApiTokens.tokenHash })
      .from(botApiTokens)
      .where(eq(botApiTokens.id, 1));
    const hash = row?.tokenHash || null;
    cachedDbHash = { hash, expiresAtMs: Date.now() + TOKEN_CACHE_TTL_MS };
    return hash;
  } catch (error) {
    console.error('Error loading bot API token hash:', error);
    return null;
  }
}

export async function verifyProvidedBotKey(providedKey: string): Promise<boolean> {
  const cleanProvided = providedKey.trim();
  if (!cleanProvided) return false;

  const envKey = process.env.WHATSAPP_BOT_API_KEY?.trim();
  if (envKey && timingSafeEqualStrings(cleanProvided, envKey)) {
    return true;
  }

  const dbHash = await getActiveDbTokenHash();
  if (!dbHash) return false;

  const providedHash = hashBotToken(cleanProvided);
  return timingSafeEqualStrings(providedHash, dbHash);
}

export async function getBotTokenStatus(): Promise<BotTokenStatus> {
  const configuredViaEnv = Boolean(process.env.WHATSAPP_BOT_API_KEY?.trim());
  const [row] = await db.select().from(botApiTokens).where(eq(botApiTokens.id, 1));
  return {
    configuredViaEnv,
    hasDbToken: Boolean(row),
    label: row?.label || 'Bot WhatsApp (Hermes)',
    tokenPrefix: row?.tokenPrefix || '',
    createdBy: row?.createdBy || '',
    updatedAt: row?.updatedAt || null,
  };
}

export async function rotateBotToken(
  actorEmail: string
): Promise<{ token: string; tokenPrefix: string; updatedAt: string }> {
  const rawToken = `mlv_bot_${crypto.randomBytes(24).toString('base64url')}`;
  const tokenHash = hashBotToken(rawToken);
  const tokenPrefix = maskBotToken(rawToken);
  const nowIso = new Date().toISOString();

  await db
    .insert(botApiTokens)
    .values({
      id: 1,
      label: 'Bot WhatsApp (Hermes)',
      tokenHash,
      tokenPrefix,
      createdBy: actorEmail.trim().toLowerCase(),
      updatedAt: nowIso,
    })
    .onConflictDoUpdate({
      target: botApiTokens.id,
      set: {
        tokenHash,
        tokenPrefix,
        createdBy: actorEmail.trim().toLowerCase(),
        updatedAt: nowIso,
      },
    });

  invalidateBotTokenCache();
  return { token: rawToken, tokenPrefix, updatedAt: nowIso };
}

export async function revokeBotToken(): Promise<void> {
  await db.delete(botApiTokens).where(eq(botApiTokens.id, 1));
  invalidateBotTokenCache();
}
