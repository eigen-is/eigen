// Whether a typed value is one domain name, such as acme.com, for a field that names a domain, such as the one a
// sign-in provider serves. A form refuses a bad one before sending it, and the server checks it again, since a request
// may come from anywhere. Case and spaces around it don't count.

const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

// The longest name DNS takes (RFC 1035).
export const DOMAIN_MAX_LENGTH = 253;

export function validateDomainName(value: string): boolean {
    const domain = value.trim().toLowerCase();
    const labels = domain.split('.');
    // The last label holds a letter, so an address such as 10.0.0.1 is no domain.
    return (
        domain.length <= DOMAIN_MAX_LENGTH &&
        labels.length >= 2 &&
        labels.every((label) => DOMAIN_LABEL.test(label)) &&
        /[a-z][^.]*$/.test(domain)
    );
}
