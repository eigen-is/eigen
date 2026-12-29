// What a login system such as authentik may do over SCIM: make an account for a person it lets into Eigen, and
// deactivate one it disables or removes. It reaches only a plain member SSO takes, never the owner, an admin or a
// guest, and never reactivates, renames or deletes anyone; that stays an admin's click. A POST or PUT it takes answers
// the body as it came plus Eigen's id, even an `active` Eigen didn't follow: authentik compares its next change with
// that answer, so another one could hide a disable. A GET or PATCH answers the account as it is.

import { isRecord } from '@workspace/lib/guards';
import { addressDomain, EMAIL_MAX_LENGTH } from '@workspace/lib/validation';
import { otherSsoAccountsOf, provenSsoDomains, ssoAccountsOf } from '../auth/sso';
import { ApiError } from '../core/errors';
import { readBoundedBodyBytes } from '../core/http';
import { logAdmin } from '../security-log/security-log';
import { accountAddressRefusal } from './address-owner';
import { deactivateUser } from './deactivate-user';
import { canUseSso, createMember, getLogins, isSsoLogin, neverSignedIn } from './member';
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

export type ScimUser = { [key: string]: unknown; id: string };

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

// Someone with an account is answered with it, and nothing is made. One who is still active and arrives inactive is
// deactivated, so a person disabled before the login system linked them doesn't wait for its next sync.
export async function createScimUser(body: ScimBody): Promise<{ created: boolean; user: ScimUser }> {
    const email = primaryEmail(body);
    if (!email) throw new ApiError(400, 'A person needs a primary email address');
    const active = activeOf(body);
    const existing = await accountOf(body, email);
    const refusal = await addressRefusal(email, existing);
    if (refusal) throw new ApiError(403, refusal);
    if (existing) {
        if (!active) await deactivatePerson([existing]);
        return { created: false, user: { ...body, id: existing.id } };
    }
    if (!active) throw new ApiError(400, 'An inactive person gets no account');
    const created = await createMember({ name: nameOf(body), email });
    logAdmin('scim', { action: 'user.created', target: referenceOfUser(created), role: 'member', ssoOnly: true });
    return { created: true, user: { ...body, id: created.id } };
}

async function accountOf(body: ScimBody, email: string): Promise<User | null> {
    return signedInAccounts(body, email)[0] ?? (await getUserByEmail(email));
}

// The accounts a person's SSO sign-in opens, since many login systems, such as authentik, send SCIM the id SSO knows
// them by. Where the ids differ it finds none.
function signedInAccounts(body: ScimBody, email: string): User[] {
    const id = body['externalId'];
    return typeof id === 'string' ? ssoAccountsOf(addressDomain(email), id) : [];
}

// Why a POST may not link or make an account at this address, null when it may.
async function addressRefusal(email: string, existing: User | null): Promise<string | null> {
    if (!canUseSso('member', email, new Set(provenSsoDomains()))) {
        return `${email} is not an address SSO takes for a member`;
    }
    if (existing) {
        const isMember = (await getOrgRole(existing.id)) === 'member';
        return isMember ? null : 'The address belongs to the owner, an admin or a guest';
    }
    const refusal = await accountAddressRefusal(email);
    if (!refusal) return null;
    return refusal === 'team' ? 'A team uses this address' : 'This address is reserved';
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

// Only `active: false` is ever written, and it comes first, whatever else the body holds. A 404 makes the login system
// POST the person again, and so link the account their SSO sign-in opens.
export async function replaceScimUser(id: string, body: ScimBody): Promise<ScimUser> {
    const user = await scimMember(id);
    const active = activeOf(body);
    const signedIn = signedInAccounts(body, user.email);
    // Someone who signs in by SSO under another id is a colleague, whose address this person had for a while.
    const isColleague =
        signedIn.length > 0 &&
        !signedIn.some((account) => account.id === user.id) &&
        getLogins(user.id).some(isSsoLogin);
    if (!active) await deactivatePerson(isColleague ? signedIn : [user, ...signedIn]);
    if ((isColleague || neverSignedIn(user.id)) && (await belongsElsewhere(user, body, active))) {
        throw new ApiError(404, 'This person signs in to another account, so POST them again');
    }
    return { ...body, id: user.id };
}

// Whether a POST of this body would answer with another account. An inactive one makes none, so it needs one there.
async function belongsElsewhere(user: User, body: ScimBody, active: boolean): Promise<boolean> {
    const email = primaryEmail(body);
    if (!email) return false;
    const existing = await accountOf(body, email);
    if (existing ? existing.id === user.id : !active) return false;
    return (await addressRefusal(email, existing)) === null;
}

// A PATCH holds only what changed, as Microsoft Entra ID sends it. As in a PUT, only `active: false` is ever written.
export async function patchScimUser(id: string, body: ScimBody): Promise<ScimUser> {
    const user = await scimMember(id);
    if (patchedActives(body).includes(false)) await deactivatePerson([user]);
    return getScimUser(id);
}

// A DELETE deactivates, so a mistake in the login system loses no mail or files.
export async function deleteScimUser(id: string): Promise<void> {
    await deactivatePerson([await scimMember(id)]);
}

// One person may have more accounts, such as one on each of two domains, and who leaves, leaves them all.
async function deactivatePerson(accounts: readonly User[]): Promise<void> {
    const all = accounts.flatMap((account) => [account, ...otherSsoAccountsOf(account.id)]);
    for (const account of new Map(all.map((one) => [one.id, one])).values()) {
        if ((await getOrgRole(account.id)) === 'member') await deactivateUser(account, 'scim');
    }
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
function primaryEmail(body: ScimBody): string | null {
    const emails = Array.isArray(body['emails']) ? body['emails'].filter(isRecord) : [];
    const value = (emails.find((email) => email['primary'] === true) ?? emails[0])?.['value'];
    return typeof value === 'string' && value.length <= EMAIL_MAX_LENGTH ? value : null;
}

function activeOf(body: ScimBody): boolean {
    return !activesIn(body).map(requireActive).includes(false);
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
        return activesIn(changes).map(readActiveWord);
    });
}

function activesIn(attributes: Record<string, unknown>): unknown[] {
    return Object.entries(attributes)
        .filter(([name]) => ACTIVE_NAMES.includes(name.toLowerCase()))
        .map(([, active]) => active);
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
