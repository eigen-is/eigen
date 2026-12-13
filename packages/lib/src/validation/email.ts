// Whether a typed value is a mail address, for every field that takes one, such as a share's people field or a
// command's /invite, and the reference grammar, which reads an address first. It is a loose shape check: whether
// anyone receives mail there is the mail server's to say. Where an address enters the server, such as a guest's
// sign-in, a share or a mail's recipient, the stricter check also refuses a domain that ends in a dot.

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// RFC 5321 caps the SMTP path at 256 octets including the angle brackets, so 254 bounds any address.
export const MAX_EMAIL_LENGTH = 254;

export function validateEmailAddress(value: string): boolean {
    return EMAIL_REGEX.test(value.trim());
}

// `bob@acme.com.` reaches the same mailbox as `bob@acme.com`, yet compares as another domain, past the member-domain
// check.
export function hasRootDot(value: string): boolean {
    return value.trim().endsWith('.');
}

// Stored references keep the loose check, so an address already stored still reads.
export function validateEnteredEmailAddress(value: string): boolean {
    return validateEmailAddress(value) && !hasRootDot(value);
}

export function validateEmailTarget(value: string, context: string): string | null {
    if (!value?.trim()) return `${context} target cannot be empty`;
    if (!validateEmailAddress(value)) return `'${value}' is not a valid email address`;
    return null;
}
