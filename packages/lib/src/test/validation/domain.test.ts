// A domain field takes one host name with a dot and a letter in its last label, in any case and with spaces around
// it, and refuses a list, an address with a scheme, path or port, a single label and an IP address.
import { expect, test } from 'bun:test';
import { validateDomainName } from '../../validation/domain';

test.each(['acme.com', ' ACME.com ', 'login.acme.co.uk', 'xn--bcher-kva.example', `${'a'.repeat(63)}.com`])(
    '%p is a domain',
    (value) => {
        expect(validateDomainName(value)).toBe(true);
    },
);

test.each([
    '',
    ' ',
    'localhost',
    'a.com,b.com',
    'https://a.com',
    'a.com.',
    'a.com/x',
    'a.com:443',
    '-a.com',
    'a-.com',
    'a..com',
    '10.0.0.1',
    'acme.123',
    `${'a'.repeat(64)}.com`,
    `${'a.'.repeat(126)}com`,
])('%p is no domain', (value) => {
    expect(validateDomainName(value)).toBe(false);
});
