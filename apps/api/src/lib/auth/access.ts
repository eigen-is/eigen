// The guards a route calls before it acts. requireSelf, requireSelfOrMember, requireTeamAccess and the like throw
// a 403 ApiError when the caller may not do this. requireLocalhost admits only callers on a trusted network,
// such as the mail containers that call the internal routes directly, and requireBearerToken a program that holds
// the key the operator set, such as a monitor. clientIpKey is the one way to read the real client IP behind Caddy,
// which the server's own rate limits key on and the security log stores.

import { timingSafeEqual } from 'node:crypto';
import { isAdminRole } from '@workspace/lib/types/admin';
import { parseOwnerId } from '@workspace/lib/types/owner';
import type { SecurityLogClient } from '@workspace/lib/types/security-log';
import { isMailAppEnabled } from '../config/env';
import { isHostedAddress, isSetupRequired } from '../config/server-config';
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

export function clientOf(request: Request, server: RequestServer): SecurityLogClient {
    return { ip: clientIpKey(request, server), browser: request.headers.get('user-agent') };
}

export function requireLocalhost(request: Request, server: RequestServer): void {
    // A second guard behind Caddy's 404: every request Caddy proxies carries these headers, and a bridge caller none,
    // so Caddy's own trusted address can't pass a client through.
    const proxied = request.headers.has('x-real-ip') || request.headers.has('x-forwarded-for');
    const ip = server?.requestIP(request)?.address;
    if (proxied || !ip || !isIpTrusted(ip)) {
        throw new ApiError(403, 'Access denied: localhost only');
    }
}

// Off, or before setup, a route behind a key answers as an unknown path does, with an empty 404. The scheme name is
// case-insensitive (RFC 9110), and both sides are hashed, so they have one length and compare in constant time.
export function requireBearerToken(authorization: string | undefined, token: string | undefined): void {
    if (!token || isSetupRequired()) throw new ApiError(404, '');
    const sent = (authorization ?? '').replace(/^bearer /i, 'Bearer ');
    if (!timingSafeEqual(sha256(sent), sha256(`Bearer ${token}`))) throw new ApiError(401, 'Unauthorized');
}

export function requireSelf(ownerId: string, userId: string): void {
    if (ownerId !== userId) {
        throw new ApiError(403, 'Access denied: ownerId does not match authenticated user');
    }
}

// A team's data is its current members' alone, so an org admin outside the team is refused as anyone else is.
export async function requireSelfOrMember(ownerId: string, userId: string): Promise<void> {
    const { type, id } = parseOwnerId(ownerId);
    if (type !== 'team') return requireSelf(ownerId, userId);
    const { teamIds } = await getMemberships(userId);
    if (!teamIds.includes(id)) throw new ApiError(403, 'Not a member of this team');
}

export function requireNonGuest(user: User): void {
    if (isGuest(user)) {
        throw new ApiError(403, 'Guests cannot access this resource');
    }
}

export function requireMailEnabled(): void {
    if (!isMailAppEnabled()) throw new ApiError(403, 'Mail is turned off on this server');
}

// A member on a sign-in provider's domain has no mailbox here, and a guest's address is never on the mail domain.
export function requireMailbox(user: User): void {
    if (!isHostedAddress(user.email)) throw new ApiError(403, 'This account has no mailbox here');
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

function sha256(text: string): Buffer {
    return Bun.CryptoHasher.hash('sha256', text);
}
