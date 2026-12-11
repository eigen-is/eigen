// The server's half of references: which accounts stand behind a stored reference now and where mail to it goes, who
// it is shown as to a member or a visitor, whether a reference a request adds names someone who may be added, and the
// border where a typed address or a mail recipient becomes one. Code that stores, mails or names a person calls these,
// such as a share or a chat notification. A member is only ever their id, so an own-domain address is never stored.

import type { CalendarPerson } from '@workspace/lib/types/calendar';
import type { Reference, ReferenceKind } from '@workspace/lib/types/owner';
import {
    emailReference,
    parseOwnerId,
    parseReference,
    referenceKind,
    referenceOf,
    teamOwnerId,
} from '@workspace/lib/types/owner';
import type { Person } from '@workspace/lib/types/public';
import { PERSON_REFUSALS } from '@workspace/lib/validation';
import { isHostedAddress, isMemberDomainAddress } from '../config/server-config';
import { ApiError } from '../core';
import { getTeam, getTeamExists, getTeamMemberIds, getTeamMembers } from '../team/team';
import type { AddressOwner } from './address-owner';
import { addressOwner } from './address-owner';
import { isGuest } from './guest';
import type { User } from './user';
import {
    getFormerMemberIdByEmail,
    getFormerMemberName,
    getUserById,
    getUsersByIdOrEmail,
    isFormerHolder,
} from './user';

// A former member and an unknown id have no account, and an address is only ever a guest's, never the member who
// holds it today, so none of them is mailed. An org owns a Home and stands for nobody.
export async function resolveReference(ref: Reference): Promise<User[]> {
    return (await resolveReferences([ref])).get(ref) ?? [];
}

// Each reference with the accounts behind it, as resolveReference gives them, in one read of the people and one of
// each team's members.
export async function resolveReferences(refs: readonly Reference[]): Promise<Map<Reference, User[]>> {
    const unique = [...new Set(refs)];
    const accounts = new Map(
        (await getUsersByIdOrEmail(unique)).flatMap((account) => [
            [account.id, account],
            [account.email, account],
        ]),
    );
    const resolved = await Promise.all(
        unique.map(async (ref): Promise<[Reference, User[]]> => {
            const account = accounts.get(ref);
            switch (referenceKind(ref)) {
                case 'person':
                    return [ref, account && !isGuest(account) ? [account] : []];
                case 'team':
                    return [ref, (await getTeamMembers(parseOwnerId(ref).id)).map((row) => row.user)];
                case 'email':
                    return [ref, account && isGuest(account) ? [account] : []];
                default:
                    return [ref, []];
            }
        }),
    );
    return new Map(resolved);
}

// Which of the given accounts stand behind any of the references now, as resolveReferences counts them.
export async function accountsAmong(refs: readonly Reference[], accountIds: readonly string[]): Promise<Set<string>> {
    const among = new Set(accountIds);
    const wanted = new Set<string>(refs);
    const teamIds = new Set<string>();
    const people: Reference[] = [];
    for (const ref of new Set(refs)) {
        const kind = referenceKind(ref);
        if (kind === 'team') teamIds.add(parseOwnerId(ref).id);
        else if (kind === 'email' || (kind === 'person' && among.has(ref))) people.push(ref);
    }
    const [accounts, members] = await Promise.all([
        people.length > 0 ? getUsersByIdOrEmail(people) : [],
        teamIds.size > 0 ? getTeamMemberIds([...teamIds], accountIds) : [],
    ]);
    const found = new Set(members);
    for (const account of accounts) {
        const named = isGuest(account) ? wanted.has(account.email) : wanted.has(account.id);
        if (named && among.has(account.id)) found.add(account.id);
    }
    return found;
}

// Where mail to a stored reference goes, given the accounts behind it: a member at today's address and an outside
// address as it is. A team, a former member and an own-domain address get none: the last reaches today's holder.
export function mailAddressOf(ref: Reference, accounts: readonly User[]): string | undefined {
    switch (referenceKind(ref)) {
        case 'person':
            return accounts[0]?.email;
        case 'email':
            return isMemberDomainAddress(ref) ? undefined : ref;
        default:
            return undefined;
    }
}

// Each value asked, as lookUpReference answers it.
export async function lookUpReferences(values: readonly string[]): Promise<Record<string, Person>> {
    const entries = await Promise.all(values.map(async (value) => [value, await lookUpReference(value)] as const));
    return Object.fromEntries(entries);
}

// The same for a visitor without a login, such as on a public link, who learns only a member's or a team's name and
// photo: an address, a guest and a former member are nobody.
export async function lookUpReferencesForVisitor(values: readonly string[]): Promise<Record<string, Person>> {
    const entries = Object.entries(await lookUpReferences(values)).map(([value, person]): [string, Person] => {
        if (person.kind === 'member') return [value, { ...person, email: '' }];
        return [value, person.kind === 'team' ? person : { kind: 'nobody' }];
    });
    return Object.fromEntries(entries);
}

// One value asked, as the browser shows it. A former member's last address stays on the server, and an address
// answers only for itself, so asking never tells who holds an address now. A value that is no reference is nobody.
export async function lookUpReference(value: string): Promise<Person> {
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

// The border where an address can't be refused, such as a mail recipient: a team's address is the team, and an
// own-domain address no member holds is nobody, as is a value that is no address.
export async function referenceForAddress(address: string): Promise<Reference | null> {
    const email = emailReference(address);
    if (!email) return null;
    if (!isMemberDomainAddress(email)) return email;
    const owner = await addressOwner(email);
    if (owner.kind === 'team') return teamOwnerId(owner.teamId);
    return owner.kind === 'user' && !isGuest(owner.user) ? referenceOfUser(owner.user) : null;
}

// An account as an event line names it: by its stamp, and by its address on a line with none.
export function calendarPersonOf(user: User): CalendarPerson {
    return { ref: referenceOfUser(user), email: user.email };
}

// An account the server holds, as it is stored: a member's id, a guest's address.
export function referenceOfUser(user: User): Reference {
    return referenceOf({ id: user.id, email: user.email, isGuest: isGuest(user) });
}

// The stamp an address added to an event takes: the member who holds it now, else the member who held it last before
// their account was deleted, so its next holder is never stamped. Null for a team's address and one no member held.
export async function stampForAddress(address: string): Promise<Reference | null> {
    return stampForOwner(await addressOwner(address), address);
}

// The stamp a guest the web form adds takes. A team's address is refused, and so is one whose mailbox this server
// hosts and that no member ever held: no mail goes there and no calendar would get the copy.
export async function stampForGuest(address: string): Promise<Reference | undefined> {
    const owner = await addressOwner(address);
    if (owner.kind === 'team') throw new ApiError(400, PERSON_REFUSALS.teamAddressGuest);
    const stamp = await stampForOwner(owner, address);
    if (stamp || !isHostedAddress(address)) return stamp ?? undefined;
    throw new ApiError(400, owner.kind === 'role' ? PERSON_REFUSALS.roleAddress : PERSON_REFUSALS.noAccountYetGuest);
}

async function stampForOwner(owner: AddressOwner, address: string): Promise<Reference | null> {
    if (owner.kind === 'user') return isGuest(owner.user) ? null : referenceOfUser(owner.user);
    if (owner.kind === 'team') return null;
    return getFormerMemberIdByEmail(address);
}

// A person stamp an event line may carry: the member who holds its address today, or a deleted member who held it, so
// a write that copies an event's people, such as a split or a move, keeps them. Null for any other value.
export async function acceptStamp(value: string, address: string): Promise<Reference | null> {
    const parsed = parseReference(value);
    const email = emailReference(address);
    if (parsed?.kind !== 'person' || !email) return null;
    const member = await getUserById(parsed.ref);
    if (member) return !isGuest(member) && member.email === email ? parsed.ref : null;
    return (await isFormerHolder(parsed.ref, email)) ? parsed.ref : null;
}

// One field takes a reference or a typed address, so a request shape need not change. A typed address crosses the
// border: a member's becomes their id and an outside one stays an address. A guest's account id is never stored.
export async function acceptReference(value: string, allowed: readonly ReferenceKind[]): Promise<Reference> {
    if (value.includes('@')) {
        const email = emailReference(value);
        if (!email) throw new ApiError(400, PERSON_REFUSALS.invalidAddress);
        const owner = await addressOwner(email);
        if (owner.kind === 'role') throw new ApiError(400, PERSON_REFUSALS.roleAddress);
        if (owner.kind === 'team') throw new ApiError(400, PERSON_REFUSALS.teamAddress);
        let ref: Reference = email;
        if (isMemberDomainAddress(email)) {
            if (owner.kind !== 'user' || isGuest(owner.user)) throw new ApiError(400, PERSON_REFUSALS.noAccountYet);
            ref = referenceOfUser(owner.user);
        }
        if (!allowed.includes(referenceKind(ref))) throw new ApiError(400, PERSON_REFUSALS.notAllowedHere);
        return ref;
    }
    const parsed = parseReference(value);
    if (!parsed || !allowed.includes(parsed.kind)) throw new ApiError(400, PERSON_REFUSALS.notAllowedHere);
    if (parsed.kind === 'person') {
        const member = await getUserById(parsed.ref);
        if (!member || isGuest(member)) throw new ApiError(400, PERSON_REFUSALS.noAccount);
    }
    if (parsed.kind === 'team' && !(await getTeamExists(parseOwnerId(parsed.ref).id))) {
        throw new ApiError(400, PERSON_REFUSALS.noTeam);
    }
    return parsed.ref;
}
