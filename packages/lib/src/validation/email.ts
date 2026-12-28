// Everything Eigen asks of a mail address: whether a typed value is one, whether it may sign in by SSO or with a
// password, its local part, its domain, the spelling people read and the one a machine takes, such as a member's
// account. The server's identity checks and the browser's forms both ask here, such as a share's people field or a
// guest's sign-in, so they never disagree.

import { regexes } from 'zod/v4/core';
import { decodeLabel } from './punycode';

// A loose shape, as only the mail server knows who gets mail. A domain holds no control character and none an address is
// punctuated with (RFC 5322 § 3.2.3): a mail server skips some of them and would deliver `bob@(x)acme.com` to Bob.
const EMAIL_REGEX = /^[^\s@]+@[^\s@()<>[\]:;\\,"\p{Cc}]+\.[^\s@()<>[\]:;\\,"\p{Cc}]+$/u;

// RFC 5321 caps the SMTP path at 256 octets including the angle brackets, so 254 bounds any address.
export const EMAIL_MAX_LENGTH = 254;

// The length goes first: the regex takes seconds on a hostile sender's 100 KB of dots.
export function validateEmailAddress(value: string): boolean {
    const address = value.trim();
    return address.length <= EMAIL_MAX_LENGTH && EMAIL_REGEX.test(address);
}

// Typed text as a clean address, or null when it is none. It is checked before and after, since folding a domain can
// drop the character that makes it no address, such as a tab, or make one: `bob@⑴acme.com` is `bob@(1)acme.com`.
export function parseEmailAddress(typed: string): string | null {
    if (!validateEmailAddress(typed)) return null;
    const address = cleanAddress(typed);
    return validateEmailAddress(address) ? address : null;
}

// The spelling Eigen compares and shows, and stores for everyone but a member's account: lower case, with the domain in
// the letters people read. An `xn--` label that stands for no domain, or for one with another `xn--` form, stays.
export function cleanAddress(address: string): string {
    const typed = address.trim();
    if (!typed.includes('@')) return typed.toLowerCase();
    let domain = addressDomain(typed);
    if (domain.includes('xn--')) {
        const readable = domain.split('.').map(decodeLabel).join('.').toLowerCase();
        if (addressDomain(readable) === domain) domain = readable;
    }
    return `${addressLocalPart(typed).toLowerCase()}@${domain}`;
}

// A username goes on the mail domain and a whole address on its own, in the one spelling a member's account has.
export function memberAddress(typed: string, mailDomain: string): string {
    return wireAddress(typed.includes('@') ? typed : `${typed.trim()}@${mailDomain}`);
}

// Lower case with the domain in its `xn--` form, the only one a URI and better-auth's password sign-in take. Text with
// no @ stays as it is.
export function wireAddress(address: string): string {
    const typed = address.trim();
    return typed.includes('@') ? `${addressLocalPart(typed).toLowerCase()}@${addressDomain(typed)}` : address;
}

export function addressLocalPart(address: string): string {
    const at = address.lastIndexOf('@');
    return at < 0 ? address : address.slice(0, at);
}

// The domain of an address, or a bare domain, as the mailer folds it (UTS #46). URL folds alike, but would cut text at a
// path or a port, which the mailer sends on, and takes seconds on a hostile sender's 100 KB, which no address can hold.
export function addressDomain(address: string): string {
    let domain = address.slice(address.lastIndexOf('@') + 1).toLowerCase();
    if (domain.length > EMAIL_MAX_LENGTH) return domain;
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

// The rule of z.email(), which better-auth checks at a password sign-in.
export function isPasswordAddress(address: string): boolean {
    return regexes.email.test(address);
}
