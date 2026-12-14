// The waitlist of a server that is not open to everyone: people ask for an invitation, and an admin accepts or
// rejects them. An accepted person gets an email with a link that expires, which they use to register. The data is
// server-wide, in its own database.

import { isAPIError } from '@better-auth/core/utils/is-api-error';
import { escapeHtml } from '@workspace/lib/html';
import type { SecurityLogClient } from '@workspace/lib/types/security-log';
import type { WaitlistEntry } from '@workspace/lib/types/waitlist';
import { cleanAddress, validateEmailAddress, validateUsername } from '@workspace/lib/validation';
import { and, desc, eq } from 'drizzle-orm';
import { createAsyncSingleton } from '../../utils/singleton';
import { auth } from '../auth/auth';
import { getServerDataPath, SERVER_DATABASES } from '../config/paths';
import { getDomain, getOrgName, getPublicConfig } from '../config/server-config';
import { getServerSettings } from '../config/server-settings';
import { ApiError } from '../core/errors';
import { ManagedDatabase } from '../core/managed-database';
import { composeInviteEmail } from '../mailer/mail-composers';
import type { OutboundMail } from '../mailer/mailer';
import { writeSecurityLog } from '../security-log/security-log';
import type { User } from '../user';
import { createMember } from '../user/member';
import { referenceOfUser } from '../user/references';
import { WAITLIST_DB_CONFIG } from './db-config';
import * as schema from './schema';

const INVITE_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

// An entry with a link that can be sent.
type InvitedEntry = WaitlistEntry & { inviteToken: string };

// The open is shared, so a second first caller waits for it instead of reading a database not open yet.
const getManagedDb = createAsyncSingleton(async () => {
    const managed = new ManagedDatabase(WAITLIST_DB_CONFIG, getServerDataPath(SERVER_DATABASES.waitlist));
    await managed.open();
    return managed;
});

async function db() {
    return (await getManagedDb()).db;
}

// The server backup's copy, through the handle the server writes with.
export async function stageWaitlistDbCopy(destPath: string): Promise<void> {
    (await getManagedDb()).stageCopy(destPath);
}

export async function submitWaitlist(typed: string, notes: string): Promise<void> {
    // Asked of the text as written, since folding a domain can drop what makes it no address, such as a tab.
    if (!validateEmailAddress(typed)) throw new ApiError(400, 'Invalid email address');
    const email = cleanAddress(typed);

    const d = await db();
    const existing = await d.select().from(schema.waitlist).where(eq(schema.waitlist.email, email)).get();

    if (existing) {
        if (existing.status === 'pending' || existing.status === 'rejected') {
            await d
                .update(schema.waitlist)
                .set({ notes, status: 'pending', updatedAt: new Date() })
                .where(eq(schema.waitlist.id, existing.id));
            return;
        }
        if (existing.status === 'invited') throw new ApiError(409, 'You have already been invited');
        throw new ApiError(409, 'This email is already registered');
    }

    await d.insert(schema.waitlist).values({
        id: crypto.randomUUID(),
        email,
        notes,
        status: 'pending',
        createdAt: new Date(),
        updatedAt: new Date(),
    });
}

export async function listWaitlist(status?: string): Promise<WaitlistEntry[]> {
    const d = await db();
    if (status) {
        return d
            .select()
            .from(schema.waitlist)
            .where(eq(schema.waitlist.status, status))
            .orderBy(desc(schema.waitlist.createdAt))
            .all();
    }
    return d.select().from(schema.waitlist).orderBy(desc(schema.waitlist.createdAt)).all();
}

export async function acceptWaitlistEntry(id: string): Promise<InvitedEntry | null> {
    const entry = await getWaitlistEntry(id);
    if (!entry || (entry.status !== 'pending' && entry.status !== 'rejected')) return null;

    const d = await db();
    const inviteToken = crypto.randomUUID();
    const inviteExpiresAt = new Date(Date.now() + INVITE_EXPIRY_MS);

    await d
        .update(schema.waitlist)
        .set({ status: 'invited', inviteToken, inviteExpiresAt, invitedAt: new Date(), updatedAt: new Date() })
        .where(eq(schema.waitlist.id, id));

    return { ...entry, status: 'invited', inviteToken, inviteExpiresAt };
}

export async function rejectWaitlistEntry(id: string): Promise<boolean> {
    const entry = await getWaitlistEntry(id);
    if (!entry || entry.status === 'registered') return false;

    const d = await db();
    await d
        .update(schema.waitlist)
        .set({ status: 'rejected', inviteToken: null, inviteExpiresAt: null, updatedAt: new Date() })
        .where(eq(schema.waitlist.id, id));
    return true;
}

export async function resendWaitlistInvite(id: string): Promise<InvitedEntry | null> {
    const entry = await getWaitlistEntry(id);
    if (entry?.status !== 'invited') return null;

    const d = await db();
    const inviteToken = crypto.randomUUID();
    const inviteExpiresAt = new Date(Date.now() + INVITE_EXPIRY_MS);

    await d
        .update(schema.waitlist)
        .set({ inviteToken, inviteExpiresAt, invitedAt: new Date(), updatedAt: new Date() })
        .where(eq(schema.waitlist.id, id));

    return { ...entry, inviteToken, inviteExpiresAt };
}

export async function validateInviteToken(token: string): Promise<WaitlistEntry | null> {
    const d = await db();
    const entry = await d.select().from(schema.waitlist).where(eq(schema.waitlist.inviteToken, token)).get();
    if (!entry) return null;
    if (entry.status !== 'invited') return null;
    if (entry.inviteExpiresAt && entry.inviteExpiresAt < new Date()) return null;
    return entry;
}

export async function registerFromInvite(
    token: string,
    name: string,
    username: string,
    password: string,
    headers: Headers,
    client: SecurityLogClient,
): Promise<Response> {
    const usernameErr = validateUsername(username.toLowerCase());
    if (usernameErr) throw new ApiError(400, usernameErr);

    const entry = await claimInviteToken(token);
    if (!entry) throw new ApiError(400, 'Invalid or expired invite link');

    const config = getPublicConfig();
    const email = `${username.toLowerCase()}@${config.mailDomain}`;

    let user: User;
    try {
        user = await createMember({ name, email, password });
    } catch (err) {
        // A refusal such as a taken username leaves the invitation open for another try.
        await reopenInvite(entry.id, token);
        if (isAPIError(err) && err.statusCode === 409) throw new ApiError(409, 'Username is already taken');
        throw err;
    }

    const d = await db();
    await d.update(schema.waitlist).set({ userId: user.id }).where(eq(schema.waitlist.id, entry.id));

    const response = await auth.api.signInEmail({ body: { email, password }, headers, asResponse: true });
    if (response.ok) {
        writeSecurityLog({
            kind: 'sign-in',
            via: 'web',
            method: 'invite',
            outcome: 'ok',
            who: referenceOfUser(user),
            ...client,
        });
    }
    return response;
}

export async function removeWaitlistEntry(id: string): Promise<void> {
    const d = await db();
    await d.delete(schema.waitlist).where(eq(schema.waitlist.id, id));
}

export function requireWaitlistEnabled(): void {
    const settings = getServerSettings();
    if (!settings.onboarding.waitlist.enabled) {
        throw new ApiError(403, 'Waitlist is not enabled');
    }
}

export function buildInviteEmail(entry: { email: string; inviteToken: string }): OutboundMail {
    const template = getServerSettings().onboarding.inviteEmail;
    const orgName = getOrgName();
    const domain = getDomain();
    const inviteLink = `https://${domain}/space/signup?token=${entry.inviteToken}`;

    const subject = template.subject
        .replaceAll('{email}', entry.email)
        .replaceAll('{orgName}', orgName)
        .replaceAll('{domain}', domain)
        .replaceAll('{inviteLink}', inviteLink);

    // The body is HTML, so every value is escaped, such as an address or an org name with `<` or `&`.
    const bodyHtml = template.body
        .replaceAll('{email}', escapeHtml(entry.email))
        .replaceAll('{orgName}', escapeHtml(orgName))
        .replaceAll('{domain}', escapeHtml(domain))
        .replaceAll('{inviteLink}', escapeHtml(inviteLink));

    return composeInviteEmail(entry.email, subject, bodyHtml, orgName);
}

// The update matches only while the token is still set, so of racing registrations only one gets the entry back.
async function claimInviteToken(token: string): Promise<WaitlistEntry | null> {
    const entry = await validateInviteToken(token);
    if (!entry) return null;

    const d = await db();
    const claimed = d
        .update(schema.waitlist)
        .set({ status: 'registered', inviteToken: null, registeredAt: new Date(), updatedAt: new Date() })
        .where(and(eq(schema.waitlist.id, entry.id), eq(schema.waitlist.inviteToken, token)))
        .returning({ id: schema.waitlist.id })
        .get();
    return claimed ? entry : null;
}

async function reopenInvite(id: string, token: string): Promise<void> {
    const d = await db();
    await d
        .update(schema.waitlist)
        .set({ status: 'invited', inviteToken: token, registeredAt: null, updatedAt: new Date() })
        .where(eq(schema.waitlist.id, id));
}

async function getWaitlistEntry(id: string): Promise<WaitlistEntry | undefined> {
    const d = await db();
    return d.select().from(schema.waitlist).where(eq(schema.waitlist.id, id)).get();
}
