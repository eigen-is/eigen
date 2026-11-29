// The server's half of references: which accounts stand behind a stored reference now, who it is shown as, whether a
// reference a request adds names someone who may be added, and the border where a typed address or a mail recipient
// becomes one. Routes that store a person, such as a share, call acceptReference; code that mails or notifies from a
// stored reference calls resolveReference; the signed-in lookup calls lookUpReferences, and a sentence the server
// writes, such as a chat emote, names its people by referenceLabel. A member is only ever their id, so an address on a
// member domain is never stored.

import type { Reference, ReferenceKind } from '@workspace/lib/types/owner';
import { parseOwnerId, parseReference, referenceOf } from '@workspace/lib/types/owner';
import type { Person } from '@workspace/lib/types/public';
import { personLabel } from '@workspace/lib/types/public';
import { PERSON_REFUSALS } from '@workspace/lib/validation';
import { isMemberDomainAddress, isRoleAddress } from '../config/server-config';
import { ApiError } from '../core';
import { getTeam, getTeamExists, getTeamMembers } from '../team/team';
import { isGuest } from './guest';
import type { User } from './user';
import { getFormerMemberName, getUserByEmail, getUserById } from './user';

// A former member and an unknown id have no account, and an address is only ever a guest's, never the member who
// holds it today, so none of them is mailed. An org owns a Home and stands for nobody.
export async function resolveReference(ref: Reference): Promise<User[]> {
    switch (parseReference(ref)?.kind) {
        case 'person': {
            const member = await getUserById(ref);
            return member && !isGuest(member) ? [member] : [];
        }
        case 'team':
            return (await getTeamMembers(parseOwnerId(ref).id)).map((row) => row.user);
        case 'email': {
            const guest = await getUserByEmail(ref);
            return guest && isGuest(guest) ? [guest] : [];
        }
        default:
            return [];
    }
}

// Each value asked, as the browser shows it. A former member's last address stays on the server, and an address
// answers only for itself, so asking never tells who holds an address now. A value that is no reference is nobody.
export async function lookUpReferences(values: readonly string[]): Promise<Record<string, Person>> {
    const entries = await Promise.all(values.map(async (value) => [value, await lookUpReference(value)] as const));
    return Object.fromEntries(entries);
}

// A stored reference in words, as the browser shows it. A value that is no reference stays as it is.
export async function referenceLabel(value: string): Promise<string> {
    return parseReference(value) ? personLabel(await lookUpReference(value)) : value;
}

// A reference a request adds: a person must be a member who exists now and a team must exist. A guest's account id
// and an own-domain address are never stored.
export async function checkReference(value: string, allowed: readonly ReferenceKind[]): Promise<Reference> {
    const parsed = parseReference(value);
    if (!parsed || !allowed.includes(parsed.kind)) throw new ApiError(400, PERSON_REFUSALS.notAllowedHere);
    const { kind, ref } = parsed;
    if (kind === 'person') {
        const member = await getUserById(ref);
        if (!member || isGuest(member)) throw new ApiError(400, PERSON_REFUSALS.noAccount);
    }
    if (kind === 'team' && !(await getTeamExists(parseOwnerId(ref).id))) {
        throw new ApiError(400, PERSON_REFUSALS.noTeam);
    }
    if (kind === 'email' && isMemberDomainAddress(ref)) {
        throw new ApiError(400, PERSON_REFUSALS.memberByAddress);
    }
    return ref;
}

// The border: a member's address becomes their id, and an outside address stays an address.
export async function translateAddress(address: string): Promise<Reference> {
    const parsed = parseReference(address.trim().toLowerCase());
    if (parsed?.kind !== 'email') throw new ApiError(400, PERSON_REFUSALS.invalidAddress);
    if (isMemberDomainAddress(parsed.ref) && isRoleAddress(parsed.ref)) {
        throw new ApiError(400, PERSON_REFUSALS.roleAddress);
    }
    const ref = await referenceForEmail(parsed.ref);
    if (!ref) {
        throw new ApiError(400, PERSON_REFUSALS.noAccountYet);
    }
    return ref;
}

// The border where an address can't be refused, such as a mail recipient: an own-domain address no member holds is
// nobody, and so is a value that is no address.
export async function referenceForAddress(address: string): Promise<Reference | null> {
    const parsed = parseReference(address.trim().toLowerCase());
    return parsed?.kind === 'email' ? referenceForEmail(parsed.ref) : null;
}

// An account the server holds, as it is stored: a member's id, a guest's address.
export function referenceOfUser(user: User): Reference {
    return referenceOf({ id: user.id, email: user.email, isGuest: isGuest(user) });
}

// One field takes a reference or a typed address, so a request shape need not change.
export async function acceptReference(value: string, allowed: readonly ReferenceKind[]): Promise<Reference> {
    return checkReference(value.includes('@') ? await translateAddress(value) : value, allowed);
}

async function lookUpReference(value: string): Promise<Person> {
    const parsed = parseReference(value);
    switch (parsed?.kind) {
        case 'person': {
            const user = await getUserById(parsed.ref);
            if (user) {
                return isGuest(user)
                    ? { kind: 'nobody' }
                    : { kind: 'member', name: user.name, email: user.email, avatar: `p/avatar/${user.id}` };
            }
            const name = await getFormerMemberName(parsed.ref);
            return name !== null ? { kind: 'former', name } : { kind: 'nobody' };
        }
        case 'team': {
            const team = await getTeam(parseOwnerId(parsed.ref).id);
            return team ? { kind: 'team', name: team.name, avatar: `p/avatar/${parsed.ref}` } : { kind: 'nobody' };
        }
        case 'email':
            return { kind: 'email', email: parsed.ref, memberDomain: isMemberDomainAddress(parsed.ref) };
        default:
            return { kind: 'nobody' };
    }
}

async function referenceForEmail(address: Reference): Promise<Reference | null> {
    if (!isMemberDomainAddress(address)) return address;
    const member = await getUserByEmail(address);
    return member && !isGuest(member) ? referenceOfUser(member) : null;
}
