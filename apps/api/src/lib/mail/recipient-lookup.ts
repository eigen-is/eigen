// Answers Postfix's questions about an address on the mail domain, which it asks over the lookup socket while a message
// arrives or a mail app sends, in socketmap's words. The alias map turns a team's address into its members', or a team
// mailbox's alias into its main address; the mailbox map names the mailbox an address gets mail in by the address that
// signs in to it, which also says who may send from it. The web app's drafts ask the same question of mailboxOf by the
// Home that holds the mailbox. The internal map refuses outside mail to an internal-only team.

import { teamOwnerId } from '@workspace/lib/types/owner';
import { wireAddress } from '@workspace/lib/validation';
import { isInternalAddress } from '../config/server-config';
import { teamMembersWithMailbox } from '../team/team-address';
import type { User } from '../user';
import { getOrgAdmins, isGuest } from '../user';
import { addressOwner } from '../user/address-owner';

const NOTFOUND = 'NOTFOUND ';

// Postfix runs only where this server hosts the mail domain, so an address on it is hosted even where MAIL_ENABLED says
// otherwise by hand; the delivery that follows then waits, as it did before Postfix asked.
export async function lookupRecipient(map: string, key: string): Promise<string> {
    if (map === 'mailbox') {
        const mailbox = await mailboxOf(key);
        return mailbox ? `OK ${mailbox.login}` : NOTFOUND;
    }
    if (map !== 'alias' && map !== 'internal') return `PERM unknown map ${map}`;
    if (!isInternalAddress(key)) return NOTFOUND;
    const owner = await addressOwner(key);
    if (owner.kind !== 'team') return NOTFOUND;
    if (map === 'internal') {
        return owner.internalOnly ? 'OK 550 5.7.1 This address only takes mail from inside the organization' : NOTFOUND;
    }
    if (owner.mailbox) return owner.alias ? `OK ${owner.mainAddress}` : NOTFOUND;
    const members = await teamMembersWithMailbox(owner.teamId);
    const admins = members.every((member) => member.deactivatedAt) ? await hostedAdmins() : [];
    const people = [...members, ...admins].map((person) => person.email);
    return people.length ? `OK ${people.join(',')}` : NOTFOUND;
}

// The mailbox mail to `address` lands in, or null when no mailbox here takes it: a person's own for their address, and a
// team mailbox for its main address and its aliases. `login` is the address that signs in to it, and `ownerId` the Home
// that holds it; two can share a login, as an account beside a team's main address does, but never an owner.
export async function mailboxOf(address: string): Promise<{ login: string; ownerId?: string } | null> {
    if (!isInternalAddress(address)) return null;
    const owner = await addressOwner(address);
    if (owner.kind === 'user') return isGuest(owner.user) ? null : { login: owner.user.email, ownerId: owner.user.id };
    // RFC 5321 asks every server to take postmaster@, but with no admin to hand it to, a message taken here would only
    // bounce after the sender left; refused at RCPT, the sender hears it at once. Named by itself, which no login is,
    // and held by no Home.
    if (owner.kind === 'role') return (await hostedAdmins()).length ? { login: wireAddress(address) } : null;
    if (owner.kind !== 'team' || !owner.mailbox) return null;
    return { login: owner.mainAddress, ownerId: teamOwnerId(owner.teamId) };
}

async function hostedAdmins(): Promise<User[]> {
    return (await getOrgAdmins()).filter((admin) => !admin.deactivatedAt && isInternalAddress(admin.email));
}
