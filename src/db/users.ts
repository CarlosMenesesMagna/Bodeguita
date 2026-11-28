import { asc, count, eq } from 'drizzle-orm';
import { db } from './index.ts';
import { authorizedEmails, users } from './schema.ts';

export class ForbiddenAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ForbiddenAccessError';
  }
}

export interface AppUser {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  role: 'admin' | 'operador';
  active: boolean;
}

export async function getOrCreateAuthorizedUser(
  uid: string,
  email: string,
  fullName?: string
): Promise<AppUser> {
  const cleanEmail = email.trim().toLowerCase();
  const displayName = (fullName || cleanEmail.split('@')[0] || 'Usuario').trim();

  try {
    // Fast read path: si el usuario y su whitelist ya están sincronizados, evita abrir transacción de escritura
    const [existingUserFast, whitelistFast] = await Promise.all([
      db.select().from(users).where(eq(users.uid, uid)).limit(1),
      db.select().from(authorizedEmails).where(eq(authorizedEmails.email, cleanEmail)).limit(1),
    ]);

    const curUser = existingUserFast[0];
    const curWhitelist = whitelistFast[0];

    if (curUser) {
      const isAllowedFast = curWhitelist ? curWhitelist.active : curUser.active;
      if (!isAllowedFast) {
        throw new ForbiddenAccessError(
          `El correo ${cleanEmail} no está autorizado en La Bodeguita de la Melivilu. Pide a la administradora que agregue tu correo en Configuración → Equipo.`
        );
      }
      const effectiveRole: 'admin' | 'operador' =
        (curWhitelist?.role || curUser.role) === 'admin' ? 'admin' : 'operador';
      const effectiveName = curWhitelist?.fullName?.trim() || displayName;

      if (
        curUser.email === cleanEmail &&
        curUser.role === effectiveRole &&
        curUser.fullName === effectiveName &&
        curUser.active
      ) {
        return {
          id: curUser.id,
          uid: curUser.uid,
          email: curUser.email,
          fullName: curUser.fullName,
          role: effectiveRole,
          active: true,
        };
      }
    }

    return await db.transaction(async (tx) => {
      const [{ totalUsers }] = await tx.select({ totalUsers: count() }).from(users);

      // Si no hay usuarios aún, quien ingresa primero queda como administradora principal
      if (totalUsers === 0) {
        await tx
          .insert(authorizedEmails)
          .values({
            email: cleanEmail,
            fullName: displayName,
            role: 'admin',
            active: true,
          })
          .onConflictDoUpdate({
            target: authorizedEmails.email,
            set: {
              fullName: displayName,
              role: 'admin',
              active: true,
            },
          });

        const [created] = await tx
          .insert(users)
          .values({
            uid,
            email: cleanEmail,
            fullName: displayName,
            role: 'admin',
            active: true,
          })
          .onConflictDoUpdate({
            target: users.uid,
            set: {
              email: cleanEmail,
              fullName: displayName,
              role: 'admin',
              active: true,
            },
          })
          .returning();

        return {
          id: created.id,
          uid: created.uid,
          email: created.email,
          fullName: created.fullName,
          role: 'admin',
          active: created.active,
        };
      }

      const [whitelistEntry] = await tx
        .select()
        .from(authorizedEmails)
        .where(eq(authorizedEmails.email, cleanEmail));

      const [existingUser] = await tx
        .select()
        .from(users)
        .where(eq(users.uid, uid));

      const isAllowed = whitelistEntry
        ? whitelistEntry.active
        : Boolean(existingUser && existingUser.active);

      if (!isAllowed) {
        throw new ForbiddenAccessError(
          `El correo ${cleanEmail} no está autorizado en La Bodeguita de la Melivilu. Pide a la administradora que agregue tu correo en Configuración → Equipo.`
        );
      }

      const effectiveRole: 'admin' | 'operador' =
        (whitelistEntry?.role || existingUser?.role) === 'admin' ? 'admin' : 'operador';
      const effectiveName = whitelistEntry?.fullName?.trim() || displayName;

      const [synced] = await tx
        .insert(users)
        .values({
          uid,
          email: cleanEmail,
          fullName: effectiveName,
          role: effectiveRole,
          active: true,
        })
        .onConflictDoUpdate({
          target: users.uid,
          set: {
            email: cleanEmail,
            fullName: effectiveName,
            role: effectiveRole,
            active: true,
          },
        })
        .returning();

      return {
        id: synced.id,
        uid: synced.uid,
        email: synced.email,
        fullName: synced.fullName,
        role: synced.role === 'admin' ? 'admin' : 'operador',
        active: synced.active,
      };
    });
  } catch (error) {
    if (error instanceof ForbiddenAccessError) {
      throw error;
    }
    console.error('Database user sync failed:', error);
    throw new Error('No se pudo validar el acceso del usuario.', { cause: error });
  }
}

export async function listAuthorizedTeam() {
  try {
    const entries = await db
      .select()
      .from(authorizedEmails)
      .orderBy(asc(authorizedEmails.createdAt));
    const registeredUsers = await db.select().from(users);
    const uidByEmail = new Map(registeredUsers.map((u) => [u.email.toLowerCase(), u]));

    return entries.map((e) => {
      const linked = uidByEmail.get(e.email.toLowerCase());
      return {
        id: e.id,
        email: e.email,
        fullName: e.fullName || linked?.fullName || '',
        role: (e.role === 'admin' ? 'admin' : 'operador') as 'admin' | 'operador',
        active: e.active,
        hasSignedIn: Boolean(linked),
        createdAt: e.createdAt.toISOString(),
      };
    });
  } catch (error) {
    console.error('Database query failed (listAuthorizedTeam):', error);
    throw new Error('No se pudo consultar el equipo autorizado.', { cause: error });
  }
}

export async function upsertAuthorizedMember(input: {
  email: string;
  fullName: string;
  role: 'admin' | 'operador';
  active: boolean;
}) {
  const cleanEmail = input.email.trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('Ingresa un correo Google válido.');
  }
  const cleanName = input.fullName.trim() || cleanEmail.split('@')[0];

  try {
    return await db.transaction(async (tx) => {
      const currentEntries = await tx.select().from(authorizedEmails);
      const activeAdmins = currentEntries.filter(
        (e) => e.active && e.role === 'admin' && e.email.toLowerCase() !== cleanEmail
      );
      if ((!input.active || input.role !== 'admin') && activeAdmins.length === 0) {
        const self = currentEntries.find((e) => e.email.toLowerCase() === cleanEmail);
        if (self && self.active && self.role === 'admin') {
          throw new Error('Debe quedar al menos una administradora activa en el sistema.');
        }
      }

      const [saved] = await tx
        .insert(authorizedEmails)
        .values({
          email: cleanEmail,
          fullName: cleanName,
          role: input.role,
          active: input.active,
        })
        .onConflictDoUpdate({
          target: authorizedEmails.email,
          set: {
            fullName: cleanName,
            role: input.role,
            active: input.active,
          },
        })
        .returning();

      await tx
        .update(users)
        .set({
          fullName: cleanName,
          role: input.role,
          active: input.active,
        })
        .where(eq(users.email, cleanEmail));

      return saved;
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes('administradora')) {
      throw error;
    }
    console.error('Database mutation failed (upsertAuthorizedMember):', error);
    throw new Error('No se pudo guardar el miembro del equipo.', { cause: error });
  }
}

export async function removeAuthorizedMember(email: string, requesterEmail: string) {
  const cleanEmail = email.trim().toLowerCase();
  if (cleanEmail === requesterEmail.trim().toLowerCase()) {
    throw new Error('No puedes eliminar tu propio acceso mientras estás conectada.');
  }

  try {
    await db.transaction(async (tx) => {
      const all = await tx.select().from(authorizedEmails);
      const target = all.find((e) => e.email.toLowerCase() === cleanEmail);
      if (!target) {
        throw new Error('Correo no encontrado en la lista de acceso.');
      }
      const remainingAdmins = all.filter(
        (e) => e.active && e.role === 'admin' && e.email.toLowerCase() !== cleanEmail
      );
      if (target.role === 'admin' && remainingAdmins.length === 0) {
        throw new Error('Debe permanecer al menos una cuenta administradora.');
      }
      await tx.delete(authorizedEmails).where(eq(authorizedEmails.email, cleanEmail));
      await tx.update(users).set({ active: false }).where(eq(users.email, cleanEmail));
    });
  } catch (error) {
    if (error instanceof Error && (error.message.includes('acceso') || error.message.includes('administradora'))) {
      throw error;
    }
    console.error('Database mutation failed (removeAuthorizedMember):', error);
    throw new Error('No se pudo revocar el acceso.', { cause: error });
  }
}
