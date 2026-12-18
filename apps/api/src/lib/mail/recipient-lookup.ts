// Answers Postfix's questions about an address on the mail domain, which it asks over the lookup socket while a message
// arrives or a mail app sends, in socketmap's words. The alias map turns a team's address into its members', or a team
// mailbox's alias into its main address; the mailbox map names the login of the mailbox an address's mail lands in,
// which may also send from that address; the internal map refuses outside mail to an internal-only team.

import { wireAddress } from '@workspace/lib/validation';
import { isInternalAddress } from '../config/server-config';
import { teamMembersWithMailbox } from '../team/team-address';
import type { User } from '../user';
import { getOrgAdmins } from '../user';
import { addressOwner, mailboxOf } from '../user/address-owner';

const NOTFOUND = 'NOTFOUND ';

// Postfix runs only where this server hosts the mail domain, so an address on it is hosted even where MAIL_ENABLED says
// otherwise by hand; the delivery that follows then waits, as it did before Postfix asked.
export async function lookupRecipient(map: string, key: string): Promise<string> {
    if (map !== 'alias' && map !== 'mailbox' && map !== 'internal') return `PERM unknown map ${map}`;
    if (!isInternalAddress(key)) return NOTFOUND;
    const owner = await addressOwner(key);
    if (map === 'mailbox') {
        // RFC 5321 asks every server to take postmaster@, but with no admin to hand it to, a message taken here would
        // only bounce after the sender left; refused at RCPT, the sender hears it at once, as for a team with nobody.
        if (owner.kind === 'role') return (await hostedAdmins()).length ? `OK ${wireAddress(key)}` : NOTFOUND;
        const mailbox = mailboxOf(owner);
        return mailbox ? `OK ${mailbox.login}` : NOTFOUND;
    }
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

async function hostedAdmins(): Promise<User[]> {
    return (await getOrgAdmins()).filter((admin) => !admin.deactivatedAt && isInternalAddress(admin.email));
}
