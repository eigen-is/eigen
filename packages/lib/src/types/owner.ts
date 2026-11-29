// Two names for who someone is. An owner id names the Home that owns a resource, such as a user's or a team's,
// and parseOwnerId reads its kind. A reference is how a person or a team is stored, such as in a share or a
// message: a member's id, a team's `team_<id>` or a guest's address. parseReference reads one with the same
// grammar, so the server and the browser accept the same references.

import { validateEmailAddress } from '../validation';

type OwnerType = 'user' | 'team' | 'org' | 'external' | 'invalid';

export type ParsedOwnerId = { type: OwnerType; id: string };

// Only parseReference makes one, so a plain address can't pass where a reference is expected.
declare const referenceBrand: unique symbol;
export type Reference = string & { readonly [referenceBrand]: true };

export type ReferenceKind = 'person' | 'team' | 'org' | 'email';

type ParsedReference = { kind: ReferenceKind; ref: Reference };

// Stands in for a team whose name the caller can't resolve — showing the raw `team_<id>` would
// leak the id of a team they aren't a member of.
export const UNRESOLVED_TEAM_LABEL = 'Team';

export function parseOwnerId(ownerId: string): ParsedOwnerId {
    // `external_a@b.com` is a valid address too, so the prefix is asked first.
    if (ownerId.startsWith('external_')) {
        return { type: 'external', id: ownerId.slice(9) };
    }

    if (validateEmailAddress(ownerId)) {
        return { type: 'user', id: ownerId.toLowerCase() };
    }

    let id = ownerId;
    let type: OwnerType = 'user';

    if (ownerId.startsWith('team_')) {
        id = ownerId.slice(5);
        type = 'team';
    }
    if (ownerId.startsWith('org_')) {
        id = ownerId.slice(4);
        type = 'org';
    }

    // Garbage keeps `id: ''`, a sentinel some callers test instead of the type.
    if (!/^[0-9a-z]{32}$/i.test(id)) {
        return { type: 'invalid', id: '' };
    }

    return { id, type };
}

// The address is asked first, because `team_lead@other.org` is one. An address in a reference is lower case with
// no space around it; an id keeps its case.
export function parseReference(value: string): ParsedReference | null {
    const parsed = { kind: referenceKind(value), ref: value };
    return isParsedReference(parsed) ? parsed : null;
}

// A member is their id and a guest their address: a guest's account id goes with the account, the address stays.
export function referenceOf(user: { id: string; email: string; isGuest: boolean }): Reference {
    return ownReference(user.isGuest ? user.email : user.id);
}

// A team's owner id is the reference its shares and messages store.
export function teamOwnerId(teamId: string): Reference {
    return ownReference(`team_${teamId}`);
}

export function orgOwnerId(orgId: string): string {
    return `org_${orgId}`;
}

export function externalOwnerId(email: string): string {
    return `external_${email}`;
}

export function isExternalOwnerId(ownerId: string): boolean {
    return ownerId.startsWith('external_');
}

// A reference whose name is not known yet, such as before the lookup answers: an address names itself.
export function unresolvedLabel(ref: Reference): string {
    const kind = parseReference(ref)?.kind;
    if (kind === 'email') return ref;
    return kind === 'team' ? UNRESOLVED_TEAM_LABEL : 'someone';
}

function referenceKind(value: string): ReferenceKind | null {
    if (isExternalOwnerId(value)) return null;
    if (validateEmailAddress(value)) return value === value.trim().toLowerCase() ? 'email' : null;
    const owner = parseOwnerId(value);
    if (owner.type === 'user') return 'person';
    if (owner.type === 'team' || owner.type === 'org') return owner.type;
    return null;
}

// For an id our own server gave, which always makes a reference.
function ownReference(value: string): Reference {
    const parsed = parseReference(value);
    if (!parsed) throw new Error(`${value} is no reference`);
    return parsed.ref;
}

// A value with a kind is a reference: the one place a string becomes one.
function isParsedReference(parsed: { kind: ReferenceKind | null; ref: string }): parsed is ParsedReference {
    return parsed.kind !== null;
}
