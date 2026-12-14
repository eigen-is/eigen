// An address that signs in by SSO has a local part of letters, digits, dots, hyphens and underscores, with no dot at
// either end or two in a row, one @ and a domain of dot-separated labels of letters, digits and hyphens. Capitals pass,
// since better-auth lower-cases the address; anything that lower-cases or escapes into something else does not. A
// local part is what comes before the last @, and a value with no @ is all local part. A domain reads as the mailer
// reads it, so every spelling that reaches one mail domain is that domain.
import { expect, test } from 'bun:test';
import {
    addressDomain,
    addressLocalPart,
    isOnMailDomain,
    isSsoAddress,
    memberAddress,
} from '../../validation/member-address';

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

const FULLWIDTH = [0xff41, 0xff43, 0xff4d, 0xff45].map((code) => String.fromCharCode(code)).join('');
const SOFT_HYPHEN = String.fromCharCode(0xad);
const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);
const IDEOGRAPHIC_STOP = String.fromCharCode(0x3002);
const MUNICH = `m${String.fromCharCode(0xfc)}nchen.de`;

test.each([
    ['jan@acme.com', 'acme.com'],
    ['jan@ACME.com', 'acme.com'],
    ['jan@acme.com.', 'acme.com'],
    [`jan@${FULLWIDTH}.com`, 'acme.com'],
    [`jan@acme${IDEOGRAPHIC_STOP}com`, 'acme.com'],
    [`jan@acme.com${IDEOGRAPHIC_STOP}`, 'acme.com'],
    [`jan@ac${SOFT_HYPHEN}me.com`, 'acme.com'],
    [`jan@ac${ZERO_WIDTH_SPACE}me.com`, 'acme.com'],
    [`jan@${MUNICH}`, 'xn--mnchen-3ya.de'],
    ['jan@xn--mnchen-3ya.de', 'xn--mnchen-3ya.de'],
    ['jan@home@acme.com', 'acme.com'],
    ['jan@localhost', 'localhost'],
    ['jan@not a domain', 'not a domain'],
    ['jan@', ''],
])('the domain of %p is %p', (address, domain) => {
    expect(addressDomain(address)).toBe(domain);
});

test('an address is on the mail domain in any spelling, and on none before the config loads', () => {
    expect(isOnMailDomain('jan@acme.com.', 'Acme.com')).toBe(true);
    expect(isOnMailDomain('jan@xn--mnchen-3ya.de', MUNICH)).toBe(true);
    expect(isOnMailDomain('jan@login.acme.com', 'acme.com')).toBe(false);
    expect(isOnMailDomain('jan@evilacme.com', 'acme.com')).toBe(false);
    expect(isOnMailDomain('jan@acme.com', undefined)).toBe(false);
});

test.each([
    [' Jan ', 'jan@acme.com'],
    ['Jan@Login.example', 'jan@login.example'],
    ['jan@login.example.', 'jan@login.example'],
    ['jan@', 'jan@'],
])('%p names the member %p', (typed, address) => {
    expect(memberAddress(typed, 'acme.com')).toBe(address);
});
