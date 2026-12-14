// Everything Eigen asks of a mail address: whether a typed value is one, whether it may sign in by SSO, its local part,
// its domain, whether that is the server's mail domain, and the address a member is known by. The server's identity
// checks and the browser's forms both ask here, such as a share's people field or a guest's sign-in, so they never
// disagree on one.

// A loose shape, which the reference grammar reads stored addresses with too: whether anyone receives mail there is the
// mail server's to say.
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// RFC 5321 caps the SMTP path at 256 octets including the angle brackets, so 254 bounds any address.
export const MAX_EMAIL_LENGTH = 254;

export function validateEmailAddress(value: string): boolean {
    return EMAIL_REGEX.test(value.trim());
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
