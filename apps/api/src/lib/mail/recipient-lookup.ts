// Answers Postfix's questions about an address on the mail domain, one answer per lookup in socketmap's words. The
// alias map expands a team's address to its members with a mailbox here, or to the admins while it has none, and an
// open one to itself too; the mailbox map takes a member's account, and a role address while an admin is there to
// take its mail; the internal map refuses outside mail to an internal-only team. Postfix asks over the lookup socket
// while a message arrives; for any other address the answer is that none is found.

import { isInternalAddress } from '../config/server-config';
import { teamMailboxes } from '../team/team-address';
import { getOrgAdmins, isGuest } from '../user';
import { addressOwner } from '../user/address-owner';

const NOTFOUND = 'NOTFOUND ';

// Postfix runs only where this server hosts the mail domain, so an address on it is hosted even where MAIL_ENABLED says
// otherwise by hand; the delivery that follows then waits, as it did before Postfix asked.
export async function lookupRecipient(map: string, key: string): Promise<string> {
    if (map !== 'alias' && map !== 'mailbox' && map !== 'internal') return `PERM unknown map ${map}`;
    if (!isInternalAddress(key)) return NOTFOUND;
    const owner = await addressOwner(key);
    if (map === 'mailbox') {
        if (owner.kind === 'user') return isGuest(owner.user) ? NOTFOUND : 'OK yes';
        // RFC 5321 asks every server to take postmaster@, but with no admin to hand it to, a message taken here would
        // only bounce after the sender left; refused at RCPT, the sender hears it at once, as for a team with nobody.
        if (owner.kind === 'role') return (await hostedAdmins()).length ? 'OK yes' : NOTFOUND;
        return NOTFOUND;
    }
    if (owner.kind !== 'team') return NOTFOUND;
    if (map === 'internal') {
        return owner.internalOnly ? 'OK 550 5.7.1 This address only takes mail from inside the organization' : NOTFOUND;
    }
    const members = await teamMailboxes(owner.teamId);
    const people = members.length ? members : await hostedAdmins();
    if (people.length === 0) return NOTFOUND;
    // An open address lists itself, which Postfix delivers once without expanding it again, so a guest's REPLY reaches
    // the team's event. With nobody behind it the address stays refused, since its own copy reaches no person.
    if (!owner.internalOnly) people.push(key.toLowerCase());
    return `OK ${people.join(',')}`;
}

async function hostedAdmins(): Promise<string[]> {
    return (await getOrgAdmins()).map((admin) => admin.email).filter(isInternalAddress);
}
