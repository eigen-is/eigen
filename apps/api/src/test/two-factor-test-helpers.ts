import { and, eq, like } from 'drizzle-orm';
import { twoFactor, user as userSchema, verification } from '../../auth-schema';
import { getAuthDrizzleDb } from '../lib/auth/auth';

// 2FA on as better-auth's own setup leaves it: the flag, and a verified secret row.
export function turnOnTwoFactor(userId: string): void {
    const db = getAuthDrizzleDb();
    db.update(userSchema).set({ twoFactorEnabled: true }).where(eq(userSchema.id, userId)).run();
    db.insert(twoFactor)
        .values({ id: crypto.randomUUID(), secret: 'seeded', backupCodes: 'seeded', userId, verified: true })
        .run();
}

// A row as better-auth writes it when someone ticks Trust this device.
export function trustDevice(userId: string): string {
    const identifier = `trust-device-${crypto.randomUUID()}`;
    const now = new Date();
    getAuthDrizzleDb()
        .insert(verification)
        .values({
            id: crypto.randomUUID(),
            identifier,
            value: userId,
            expiresAt: new Date(now.getTime() + 86_400_000),
            createdAt: now,
            updatedAt: now,
        })
        .run();
    return identifier;
}

export function trustedDevices(userId: string): string[] {
    return getAuthDrizzleDb()
        .select({ identifier: verification.identifier })
        .from(verification)
        .where(and(like(verification.identifier, 'trust-device-%'), eq(verification.value, userId)))
        .all()
        .map((row) => row.identifier);
}

export function twoFactorState(userId: string) {
    const db = getAuthDrizzleDb();
    return {
        enabled: db.select().from(userSchema).where(eq(userSchema.id, userId)).get()?.twoFactorEnabled,
        secrets: db.select().from(twoFactor).where(eq(twoFactor.userId, userId)).all().length,
    };
}
