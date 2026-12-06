// The guards a route calls before it acts. requireSelf, requireAdmin, requireTeamAccess and the like throw
// a 403 ApiError when the caller may not do this. requireLocalhost admits only callers on a trusted network,
// such as the mail containers that call the internal routes directly. clientIpKey is the one way to read
// the real client IP behind Caddy, which the server's own rate limits key on.

import { isAdminRole } from '@workspace/lib/types/admin';
import { isMailAppEnabled } from '../config/env';
import { ApiError } from '../core/errors';
import type { User } from '../user';
import { getMemberships, getOrgRole, isGuest } from '../user';
import { isIpTrusted } from './trusted-networks';

type RequestServer = { requestIP(req: Request): { address: string } | null } | null;

// Caddy overwrites X-Real-IP and X-Forwarded-For on the routes it proxies, so a client cannot fake them. A bridge
// caller, such as Postfix, connects directly, so its socket peer is the key.
export function clientIpKey(request: Request, server: RequestServer): string {
    return (
        request.headers.get('x-real-ip') ??
        request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
        server?.requestIP(request)?.address ??
        'unknown'
    );
}

export function requireLocalhost(request: Request, server: RequestServer): void {
    // A second guard behind Caddy's 404: every request Caddy proxies carries these headers, and a bridge caller none,
    // so Caddy's own trusted address can't pass a client through.
    if (request.headers.has('x-real-ip') || request.headers.has('x-forwarded-for')) {
        throw new ApiError(403, 'Access denied: localhost only');
    }
    const ip = server?.requestIP(request)?.address;
    // requestIP() is null once the peer's socket is gone, and a request handled without a server has no peer at all.
    if (!ip) return;
    if (!isIpTrusted(ip)) {
        throw new ApiError(403, 'Access denied: localhost only');
    }
}

export function requireSelf(ownerId: string, userId: string): void {
    if (ownerId !== userId) {
        throw new ApiError(403, 'Access denied: ownerId does not match authenticated user');
    }
}

export function requireNonGuest(user: User): void {
    if (isGuest(user)) {
        throw new ApiError(403, 'Guests cannot access this resource');
    }
}

export function requireMailEnabled(): void {
    if (!isMailAppEnabled()) throw new ApiError(403, 'Mail is turned off on this server');
}

export async function requireTeamAccess(userId: string, teamId: string): Promise<'admin' | 'member'> {
    if (isAdminRole(await getOrgRole(userId))) return 'admin';
    const memberships = await getMemberships(userId);
    if (!memberships.teamIds.includes(teamId)) throw new ApiError(403, 'Not a member of this team');
    return 'member';
}

export async function requireTeamAdmin(userId: string, teamId: string): Promise<void> {
    const access = await requireTeamAccess(userId, teamId);
    if (access !== 'admin') throw new ApiError(403, 'Admin or owner role required');
}

export async function requireAdmin(userId: string): Promise<void> {
    if (!isAdminRole(await getOrgRole(userId))) throw new ApiError(403, 'Admin or owner role required');
}

export async function requireOwner(userId: string): Promise<void> {
    if ((await getOrgRole(userId)) !== 'owner') throw new ApiError(403, 'Only the server owner can do this');
}
