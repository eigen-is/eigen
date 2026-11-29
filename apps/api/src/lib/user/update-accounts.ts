// The accounts a migration of Eigen 0.5.0 converts a stored address with. Until 0.5.0 a share, a history row and a
// notification named a member by address, and only the update pass, which runs before the server serves, knows who
// held each address at the update. It hands them to the migrations that ask, such as a mount's, and every other
// opener gets NO_ACCOUNTS, so a database the pass never saw is refused and not converted with a later day's accounts.
// It loads nothing that opens a file, because ./eigen restore loads the same migrations beside a live server.

import type { Reference } from '@workspace/lib/types/owner';
import { parseReference, referenceOf } from '@workspace/lib/types/owner';
import { ApiError } from '../core/errors';

export type UpdateAccounts = {
    // The member's id for a member's address, the address for an outside one, and null for an address on a member
    // domain that no member holds.
    convertAddress(address: string): Reference | null;
    // A history row's actor, stored as the account id beside the address. A deleted member keeps their id, so they
    // are never merged with a later holder of the address.
    convertActor(userId: string, address: string): Reference;
};

// A database from before 0.5.0 that holds something only the update pass could convert.
export class NotConvertedError extends ApiError {
    public constructor() {
        super(503, 'This database was made before Eigen 0.5.0 and was not converted at the update');
    }
}

export const NO_ACCOUNTS: UpdateAccounts = {
    convertAddress() {
        throw new NotConvertedError();
    },
    convertActor() {
        throw new NotConvertedError();
    },
};

// The members are read at the first question, so a database with nothing to convert never reads the accounts.
export function accountsFrom(
    loadMembers: () => readonly { id: string; email: string }[],
    isMemberDomain: (address: string) => boolean,
): UpdateAccounts {
    let memberByAddress: Map<string, Reference> | undefined;
    const members = () =>
        (memberByAddress ??= new Map(
            loadMembers().map((member) => [member.email.toLowerCase(), referenceOf({ ...member, isGuest: false })]),
        ));
    let memberIds: Set<string> | undefined;
    return {
        convertAddress(address) {
            const lower = address.trim().toLowerCase();
            const member = members().get(lower);
            if (member) return member;
            if (isMemberDomain(lower)) return null;
            return parseReference(lower)?.ref ?? null;
        },
        convertActor(userId, address) {
            memberIds ??= new Set(members().values());
            const lower = address.trim().toLowerCase();
            const keepsId = lower === '' || isMemberDomain(lower) || memberIds.has(userId);
            const actor = parseReference(keepsId ? userId : lower)?.ref;
            if (!actor) throw new Error(`The actor ${userId} <${address}> is no reference`);
            return actor;
        },
    };
}
