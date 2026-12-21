// What a login system such as authentik may do over SCIM: make an account for a person it lets into Eigen, and
// deactivate one it disables or removes. It reaches only a plain member SSO takes, never the owner, an admin or a
// guest, and it never reactivates, renames or deletes anyone; that stays an admin's click. Every answer repeats the
// person as the login system sent them, with Eigen's id and state, so its next full sync finds nothing to change.

import { isRecord } from '@workspace/lib/guards';
import { EMAIL_MAX_LENGTH } from '@workspace/lib/validation';
import { provenSsoDomains } from '../auth/sso';
import { ApiError } from '../core/errors';
import { logAdmin } from '../security-log/security-log';
import { accountAddressRefusal } from './address-owner';
import { deactivateUser } from './deactivate-user';
import { canUseSso, createMember } from './member';
import { referenceOfUser } from './references';
import type { User } from './user';
import { getOrgRole, getUserByEmail, getUserById } from './user';

export const SCIM_SCHEMAS = {
    user: 'urn:ietf:params:scim:schemas:core:2.0:User',
    serviceProviderConfig: 'urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig',
    listResponse: 'urn:ietf:params:scim:api:messages:2.0:ListResponse',
    error: 'urn:ietf:params:scim:api:messages:2.0:Error',
} as const;

// A person as the login system sent them, every key kept, with Eigen's id and whether the account is active here.
export type ScimUser = { [key: string]: unknown; id: string; active: boolean };

type ScimBody = Record<string, unknown>;

// The body as sent: a schema would drop the keys it doesn't name, which the answer must repeat.
export function readScimBody(text: string): ScimBody {
    let body: unknown;
    try {
        body = JSON.parse(text);
    } catch {
        throw new ApiError(400, 'The body is not JSON');
    }
    if (!isRecord(body)) throw new ApiError(400, 'The body is not a SCIM resource');
    return body;
}

// An address with an account answers with that account and makes nothing. One that is still active and arrives
// inactive is deactivated, so a person disabled before the login system linked them doesn't wait for its next sync.
export async function createScimUser(body: ScimBody): Promise<{ created: boolean; user: ScimUser }> {
    const email = primaryEmail(body);
    const active = activeOf(body);
    if (!canUseSso('member', email, new Set(provenSsoDomains()))) {
        throw new ApiError(403, `${email} is not an address SSO takes for a member`);
    }
    const existing = await getUserByEmail(email);
    if (existing) {
        if (!(await isScimMember(existing))) {
            throw new ApiError(403, 'The address belongs to the owner, an admin or a guest');
        }
        if (!active && !existing.deactivatedAt) await deactivateUser(existing, 'scim');
        return { created: false, user: { ...body, id: existing.id, active: active && !existing.deactivatedAt } };
    }
    if (!active) throw new ApiError(400, 'An inactive person gets no account');
    const refusal = await accountAddressRefusal(email);
    if (refusal) throw new ApiError(403, refusal === 'team' ? 'A team uses this address' : 'This address is reserved');
    const created = await createMember({ name: nameOf(body), email });
    logAdmin('scim', { action: 'user.created', target: referenceOfUser(created), role: 'member', ssoOnly: true });
    return { created: true, user: { ...body, id: created.id, active: true } };
}

export async function getScimUser(id: string): Promise<ScimUser> {
    const user = await scimMember(id);
    return {
        schemas: [SCIM_SCHEMAS.user],
        id: user.id,
        userName: user.email,
        displayName: user.name,
        emails: [{ value: user.email, primary: true }],
        active: !user.deactivatedAt,
    };
}

// Only `active: false` is ever written. It wins over whatever else the body holds, such as an address the login
// system already took away, so a person who leaves is never kept in by a refused change.
export async function replaceScimUser(id: string, body: ScimBody): Promise<ScimUser> {
    const user = await scimMember(id);
    const active = activeOf(body);
    if (!active && !user.deactivatedAt) await deactivateUser(user, 'scim');
    return { ...body, id: user.id, active: active && !user.deactivatedAt };
}

// A DELETE deactivates, so a mistake in the login system loses no mail or files.
export async function deleteScimUser(id: string): Promise<void> {
    const user = await scimMember(id);
    if (!user.deactivatedAt) await deactivateUser(user, 'scim');
}

// A member SSO no longer takes is a 403, not a 404, which the login system would take as gone and forget them by.
async function scimMember(id: string): Promise<User> {
    const user = await getUserById(id);
    if (!user || (await getOrgRole(user.id)) !== 'member') {
        throw new ApiError(404, 'No member SCIM may change has this id');
    }
    if (!canUseSso('member', user.email, new Set(provenSsoDomains()))) {
        throw new ApiError(403, "SSO does not take this member's address, such as when its domain is no longer proven");
    }
    return user;
}

async function isScimMember(user: User): Promise<boolean> {
    return canUseSso(await getOrgRole(user.id), user.email, new Set(provenSsoDomains()));
}

// The email marked primary, else the first: RFC 7643 lets a client mark none.
function primaryEmail(body: ScimBody): string {
    const emails = Array.isArray(body['emails']) ? body['emails'].filter(isRecord) : [];
    const value = (emails.find((email) => email['primary'] === true) ?? emails[0])?.['value'];
    if (typeof value !== 'string' || value === '' || value.length > EMAIL_MAX_LENGTH) {
        throw new ApiError(400, 'A person needs a primary email address');
    }
    return value;
}

function activeOf(body: ScimBody): boolean {
    if (!('active' in body)) return true;
    const active = body['active'];
    if (typeof active !== 'boolean') throw new ApiError(400, '"active" must be true or false');
    return active;
}

// The account's create hook trims the name, shortens it and falls back to the address.
function nameOf(body: ScimBody): string {
    const name = isRecord(body['name']) ? body['name'] : {};
    const parts = [name['givenName'], name['familyName']].filter((part) => typeof part === 'string');
    const named = [body['displayName'], name['formatted'], parts.join(' ')].find(
        (value): value is string => typeof value === 'string' && value.trim() !== '',
    );
    return named ?? '';
}
