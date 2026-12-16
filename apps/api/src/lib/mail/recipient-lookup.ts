// Answers Postfix's questions about an address on the mail domain, which it asks over the lookup socket while a message
// arrives or a mail app sends, in socketmap's words. The alias map turns a team's address into its members', or a team
// mailbox's alias into its main address; the mailbox map names the mailbox an address gets mail in by the address that
// signs in to it, which also says who may send from it, in a mail app or in the web app's drafts; the internal map
// refuses outside mail to an internal-only team.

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
        const login = await mailboxLogin(key);
        return login ? `OK ${login}` : NOTFOUND;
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

// The address that signs in to the mailbox mail to `address` lands in, or null when no mailbox here takes it: a person's
// own address, and a team mailbox's main address for its main address and its aliases.
export async function mailboxLogin(address: string): Promise<string | null> {
    if (!isInternalAddress(address)) return null;
    const owner = await addressOwner(address);
    if (owner.kind === 'user') return isGuest(owner.user) ? null : owner.user.email;
    // RFC 5321 asks every server to take postmaster@, but with no admin to hand it to, a message taken here would only
    // bounce after the sender left; refused at RCPT, the sender hears it at once. Named by itself, which no login is.
    if (owner.kind === 'role') return (await hostedAdmins()).length ? wireAddress(address) : null;
    return owner.kind === 'team' && owner.mailbox ? owner.mainAddress : null;
}

async function hostedAdmins(): Promise<User[]> {
    return (await getOrgAdmins()).filter((admin) => !admin.deactivatedAt && isInternalAddress(admin.email));
}
