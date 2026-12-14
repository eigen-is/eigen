// What an address is made of and where it belongs: its local part, the name an account gets when nobody gave one, and
// its domain, whether that is the server's mail domain, and whether the address may sign in by SSO. And the address a
// member is known by, from what was typed into a username field, such as the login page's or the admin's Create user
// dialog's. The server's identity checks and the browser's forms read a domain here, so they never disagree on one.

// A username goes on the mail domain and a whole address on its own, in the one spelling an account has.
export function memberAddress(typed: string, mailDomain: string): string {
    const value = typed.trim();
    const address = value.includes('@') ? value : `${value}@${mailDomain}`;
    return `${addressLocalPart(address).toLowerCase()}@${addressDomain(address)}`;
}

export function addressLocalPart(address: string): string {
    const at = address.lastIndexOf('@');
    return at < 0 ? address : address.slice(0, at);
}

// The domain as a mailer reads it, so every spelling that reaches one mailbox is one domain: capitals, the DNS root's
// dot at the end, fullwidth letters, invisible characters, and an international domain as its xn-- form. URL folds a
// host the same way (UTS #46) in the browser and on the server, and leaves the root's dot.
export function addressDomain(address: string): string {
    const domain = address.slice(address.lastIndexOf('@') + 1).toLowerCase();
    const url = `http://${domain}`;
    return (URL.canParse(url) ? new URL(url).hostname : domain).replace(/\.$/, '');
}

// Before the config loads there is no mail domain, and no address is on it.
export function isOnMailDomain(address: string, mailDomain: string | undefined): boolean {
    return !!mailDomain && addressDomain(address) === addressDomain(mailDomain);
}

// Many mail servers read a quoted, tagged or routed local part as another mailbox, and a character past ASCII can
// lower-case into a plain one, so either would make a look-alike member.
export function isSsoAddress(address: string): boolean {
    return /^[\w-]+(\.[\w-]+)*@[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*$/.test(
        address,
    );
}
