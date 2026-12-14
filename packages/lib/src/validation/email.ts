// Everything Eigen asks of a mail address: whether a typed value is one, whether it may sign in by SSO, its local part,
// its domain, and the address a member is known by. The server's identity checks and the browser's forms both ask here,
// such as a share's people field or a guest's sign-in, so they never disagree on one.

// A loose shape, which the reference grammar reads stored addresses with too: whether anyone receives mail there is the
// mail server's to say. A domain holds none of the characters an address is punctuated with (RFC 5322 § 3.2.3) and no
// control character, since a mail server skips some of them and would deliver `bob@(x)acme.com` to Bob.
const EMAIL_REGEX = /^[^\s@]+@[^\s@()<>[\]:;\\,"\p{Cc}]+\.[^\s@()<>[\]:;\\,"\p{Cc}]+$/u;

// RFC 5321 caps the SMTP path at 256 octets including the angle brackets, so 254 bounds any address.
export const EMAIL_MAX_LENGTH = 254;

// The length goes first: the regex takes seconds on a hostile sender's 100 KB of dots.
export function validateEmailAddress(value: string): boolean {
    const address = value.trim();
    return address.length <= EMAIL_MAX_LENGTH && EMAIL_REGEX.test(address);
}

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

// The domain of an address, or a bare domain, as the mailer reads it, so every spelling that reaches one mailbox is one
// domain. URL folds a host as the mailer does (UTS #46), in the browser too, but would cut text at a path or a port,
// which the mailer sends on as it is.
export function addressDomain(address: string): string {
    let domain = address.slice(address.lastIndexOf('@') + 1).toLowerCase();
    const url = `http://${domain}`;
    if (!/[/\\?#%:]/.test(domain) && URL.canParse(url)) domain = new URL(url).hostname;
    while (domain.endsWith('.')) domain = domain.slice(0, -1);
    return domain;
}

// Many mail servers read a quoted, tagged or routed local part as another mailbox, and a character past ASCII can
// lower-case into a plain one, so either would make a look-alike member.
export function isSsoAddress(address: string): boolean {
    return /^[\w-]+(\.[\w-]+)*@[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*$/.test(
        address,
    );
}
