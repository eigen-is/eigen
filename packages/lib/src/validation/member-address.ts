// The address a member is known by, from what was typed into a username field, such as the login page's or the admin's
// Create user dialog's: trimmed and lower-cased, a whole address as typed and a username on the mail domain. And the
// parts of an address: its local part, the name an account gets when nobody gave one, and its domain, in lower case as
// the server stores member domains and a sign-in provider's domain. And whether an address may sign in by SSO.

export function memberAddress(typed: string, mailDomain: string): string {
    const value = typed.trim();
    return (value.includes('@') ? value : `${value}@${mailDomain}`).toLowerCase();
}

export function addressLocalPart(address: string): string {
    const at = address.lastIndexOf('@');
    return at < 0 ? address : address.slice(0, at);
}

export function addressDomain(address: string): string {
    return address.slice(address.lastIndexOf('@') + 1).toLowerCase();
}

// Many mail servers read a quoted, tagged or routed local part as another mailbox, and a character past ASCII can
// lower-case into a plain one, so either would make a look-alike member.
export function isSsoAddress(address: string): boolean {
    return /^[\w-]+(\.[\w-]+)*@[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*$/.test(
        address,
    );
}
