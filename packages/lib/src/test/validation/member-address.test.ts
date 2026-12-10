// An address that signs in by SSO has a local part of letters, digits, dots, hyphens and underscores, with no dot at
// either end or two in a row, one @ and a domain of dot-separated labels of letters, digits and hyphens. Capitals pass,
// since better-auth lower-cases the address; anything that lower-cases or escapes into something else does not. A
// local part is what comes before the last @, and a value with no @ is all local part.
import { expect, test } from 'bun:test';
import { addressLocalPart, isSsoAddress } from '../../validation/member-address';

test.each(['jan@acme.com', 'Jan.Doe-1@Acme.com', 'jan_doe@login.acme.co.uk', '-jan@a-b.example', 'j@a'])(
    '%p signs in by SSO',
    (value) => {
        expect(isSsoAddress(value)).toBe(true);
    },
);

test.each([
    '',
    'jan',
    '@acme.com',
    'jan@',
    '"postmaster"@acme.com',
    'postmaster+x@acme.com',
    'jan%evil.com@acme.com',
    'evil.com!jan@acme.com',
    'ja<n>@acme.com',
    '.jan@acme.com',
    'jan.@acme.com',
    'ja..n@acme.com',
    'jan@other.org@acme.com',
    'jan@.acme.com',
    'jan@acme.com.',
    'jan@acme..com',
    'jan@-acme.com',
    'jan@acme-.com',
    'jan@acme_x.com',
    ' jan@acme.com',
    `j${String.fromCharCode(0xfc)}rgen@acme.com`,
    `${String.fromCharCode(0x212a)}ai@acme.com`,
])('%p does not sign in by SSO', (value) => {
    expect(isSsoAddress(value)).toBe(false);
});

test.each([
    ['jan@acme.com', 'jan'],
    ['"jan@home"@acme.com', '"jan@home"'],
    ['urn:uuid:abc', 'urn:uuid:abc'],
])('the local part of %p is %p', (address, local) => {
    expect(addressLocalPart(address)).toBe(local);
});
