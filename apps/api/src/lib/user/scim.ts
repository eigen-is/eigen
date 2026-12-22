// What a login system such as authentik may do over SCIM: make an account for a person it lets into Eigen, and
// deactivate one it disables or removes. It reaches only a plain member SSO takes, never the owner, an admin or a
// guest, and it never reactivates, renames or deletes anyone; that stays an admin's click. The answer to a POST
// or PUT repeats the person as the login system sent them, with Eigen's id and state, so its next full sync finds
// nothing to change; a GET or PATCH answers with the person built from the account.

import { isRecord } from '@workspace/lib/guards';
import { EMAIL_MAX_LENGTH } from '@workspace/lib/validation';
import { provenSsoDomains } from '../auth/sso';
import { ApiError } from '../core/errors';
import { readBoundedBodyBytes } from '../core/http';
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

// RFC 7643 reads attribute names in any case, and RFC 7644 lets a path carry the schema in front.
const ACTIVE_NAMES = ['active', `${SCIM_SCHEMAS.user}:active`.toLowerCase()];

// A person with Eigen's id and whether the account is active here, beside any key the login system sent.
export type ScimUser = { [key: string]: unknown; id: string; active: boolean };

type ScimBody = Record<string, unknown>;

// One person, with room for a photo a login system sends inside it.
const SCIM_BODY_MAX_BYTES = 1024 * 1024;

// The body as sent: a schema would drop the keys it doesn't name, which the answer must repeat.
export async function readScimBody(request: Request): Promise<ScimBody> {
    const bytes = await readBoundedBodyBytes(request, SCIM_BODY_MAX_BYTES);
    let body: unknown;
    try {
        body = JSON.parse(new TextDecoder().decode(bytes));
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
        if ((await getOrgRole(existing.id)) !== 'member') {
            throw new ApiError(403, 'The address belongs to the owner, an admin or a guest');
        }
        if (!active) await deactivateUser(existing, 'scim');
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
    if (!active) await deactivateUser(user, 'scim');
    return { ...body, id: user.id, active: active && !user.deactivatedAt };
}

// A PATCH holds only what changed, as Microsoft Entra ID sends it. As in a PUT, only `active: false` is ever written.
export async function patchScimUser(id: string, body: ScimBody): Promise<ScimUser> {
    const user = await scimMember(id);
    if (patchedActives(body).includes(false)) await deactivateUser(user, 'scim');
    return getScimUser(id);
}

// A DELETE deactivates, so a mistake in the login system loses no mail or files.
export async function deleteScimUser(id: string): Promise<void> {
    await deactivateUser(await scimMember(id), 'scim');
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
    return 'active' in body ? requireActive(body['active']) : true;
}

function requireActive(active: unknown): boolean {
    if (typeof active !== 'boolean') throw new ApiError(400, '"active" must be true or false');
    return active;
}

// Every value the operations give `active`. Entra ID names an attribute by an operation's path, Okta by a key of its
// value.
function patchedActives(body: ScimBody): boolean[] {
    const operations = body['Operations'];
    if (!Array.isArray(operations) || !operations.every(isRecord)) {
        throw new ApiError(400, 'A PATCH needs a list of "Operations"');
    }
    return operations.flatMap(({ path, value }) => {
        const changes = typeof path === 'string' && path !== '' ? { [path]: value } : value;
        if (!isRecord(changes)) throw new ApiError(400, 'An operation needs a "path" or a value that names attributes');
        return Object.entries(changes)
            .filter(([name]) => ACTIVE_NAMES.includes(name.toLowerCase()))
            .map(([, active]) => readActiveWord(active));
    });
}

// Entra ID sends the words "True" and "False" unless its compliance flag is on.
function readActiveWord(value: unknown): boolean {
    const word = typeof value === 'string' ? value.toLowerCase() : value;
    if (word === 'true') return true;
    if (word === 'false') return false;
    return requireActive(value);
}

// The account's create hook trims the name, shortens it and falls back to the address.
function nameOf(body: ScimBody): string {
    const name = body['displayName'];
    return typeof name === 'string' ? name : '';
}
