// An address that signs in by SSO has a local part of letters, digits, dots, hyphens and underscores, with no dot at
// either end or two in a row, one @ and a domain of dot-separated labels of letters, digits and hyphens. Capitals pass,
// since better-auth lower-cases the address; anything that lower-cases or escapes into something else does not. A
// local part is what comes before the last @, and a value with no @ is all local part. A domain reads as the mailer
// reads it, so every spelling that reaches one mail domain is that domain, and text no mailer sends there is not.
// A clean address is lower case with its domain readable, the same for every spelling; an xn-- label that stands for no
// name stays as it is.
import { expect, test } from 'bun:test';
import { domainToUnicode } from 'node:url';
import { emailReference } from '../../types/owner';
import {
    addressDomain,
    addressLocalPart,
    cleanAddress,
    EMAIL_MAX_LENGTH,
    isSsoAddress,
    memberAddress,
    parseEmailAddress,
    validateEmailAddress,
} from '../../validation/email';
import { isPasswordAddress } from '../../validation/password-address';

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

// The API's SSO sign-in test asks better-auth the same.
test.each([
    ['jan@acme.com', true],
    ['jan+x@acme.com', true],
    ["o'brien@acme.com", true],
    ['jan@xn--mnchen-3ya.de', true],
    [`j${String.fromCharCode(0xfc)}rgen@acme.com`, false],
    ['.jan@acme.com', false],
    ['a..b@acme.com', false],
    ['a&b@acme.com', false],
    ['jan@xn--e1afmkfd.xn--p1ai', false],
])('a password signs in %p: %p', (address, signsIn) => {
    expect(isPasswordAddress(address)).toBe(signsIn);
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
    ['Acme.com.', 'acme.com'],
    ['jan@acme.com..', 'acme.com'],
    ['jan@acme.com/x.y', 'acme.com/x.y'],
    ['jan@acme.com?x.y', 'acme.com?x.y'],
    ['jan@acme.com#x.y', 'acme.com#x.y'],
    ['jan@acme.com\\x.y', 'acme.com\\x.y'],
    ['jan@acme.com:80', 'acme.com:80'],
    ['jan@acme%2Ecom', 'acme%2ecom'],
    ['jan@localhost', 'localhost'],
    ['jan@not a domain', 'not a domain'],
    ['jan@', ''],
])('the domain of %p is %p', (address, domain) => {
    expect(addressDomain(address)).toBe(domain);
    expect(addressDomain(domain)).toBe(domain);
});

// A mail server skips or unquotes these, so each would reach jan@acme.com while it reads as another domain.
test.each([
    'jan@acme.com>',
    'jan@acme.com>.',
    'jan@<acme.com',
    'jan@acme.com(x)',
    'jan@(x)acme.com',
    'jan@"acme.com"',
    'jan@acme\\.com',
    'jan@acme.com,x.y',
    'jan@acme.com:25',
    'jan@[10.0.0.2]',
    `jan@acme.com${String.fromCharCode(0x7f)}`,
])('%p is no address', (value) => {
    expect(validateEmailAddress(value)).toBe(false);
});

test.each(['jan@acme.com', 'jan@acme.com.', `jan@${MUNICH}`, '"jan(x)"@acme.com', 'jan@a-b.example'])(
    '%p is an address',
    (value) => {
        expect(validateEmailAddress(value)).toBe(true);
    },
);

test('an address is at most 254 characters', () => {
    const longest = `${'j'.repeat(EMAIL_MAX_LENGTH - '@acme.com'.length)}@acme.com`;
    expect(validateEmailAddress(` ${longest} `)).toBe(true);
    expect(validateEmailAddress(`j${longest}`)).toBe(false);
});

test.each([
    [' Jan ', 'jan@acme.com'],
    ['Jan@Login.example', 'jan@login.example'],
    ['jan@login.example.', 'jan@login.example'],
    ['jan@', 'jan@'],
])('%p names the member %p', (typed, address) => {
    expect(memberAddress(typed, 'acme.com')).toBe(address);
});

const FASS = `fa${String.fromCharCode(0xdf)}.de`;
const CYRILLIC_A = String.fromCharCode(0x430);
const RUSSIAN = 'xn--e1afmkfd.xn--p1ai';

test.each([
    [' Zoe@Other.org ', 'zoe@other.org'],
    [`Zoe@${MUNICH}`, `zoe@${MUNICH}`],
    [`zoe@${MUNICH.toUpperCase()}.`, `zoe@${MUNICH}`],
    ['zoe@xn--mnchen-3ya.de', `zoe@${MUNICH}`],
    ['zoe@XN--MNCHEN-3YA.DE.', `zoe@${MUNICH}`],
    ['zoe@mail.xn--mnchen-3ya.de', `zoe@mail.${MUNICH}`],
    [`zoe@${FULLWIDTH}.com`, 'zoe@acme.com'],
    [`zoe@${FASS}`, `zoe@${FASS}`],
    ['zoe@fass.de', 'zoe@fass.de'],
    [`zoe@${CYRILLIC_A}cme.com`, `zoe@${CYRILLIC_A}cme.com`],
    [`zoe@${RUSSIAN}`, `zoe@${domainToUnicode(RUSSIAN)}`],
    ['zoe@acme.com/x.y', 'zoe@acme.com/x.y'],
    ['Not an address', 'not an address'],
    ['', ''],
])('%p is kept as %p', (typed, clean) => {
    expect(cleanAddress(typed)).toBe(clean);
    expect(cleanAddress(clean)).toBe(clean);
    expect(addressDomain(clean)).toBe(addressDomain(typed.trim()));
});

// The sign-in limit counts by the clean address and a lookup finds a member by theirs, so a spelling only one of them
// folds would get guesses of its own.
test.each([
    ['plain', 'acme.com'],
    ['with a dot', 'ACME.com.'],
    ['with invisible padding', `acme.com${SOFT_HYPHEN.repeat(EMAIL_MAX_LENGTH - 'acme.com'.length)}`],
    ['longer than is folded', `acme.com${SOFT_HYPHEN.repeat(EMAIL_MAX_LENGTH)}`],
    ['in encoded labels longer than is folded', `${'xn--mnchen-3ya.'.repeat(20)}de`],
    ['international', MUNICH],
])('a member address and a clean one fold a domain alike: %s', (_, domain) => {
    const typed = ` Bob@${domain} `;
    expect(cleanAddress(memberAddress(typed, 'x.example'))).toBe(cleanAddress(typed));
    expect(memberAddress(cleanAddress(typed), 'x.example')).toBe(memberAddress(typed, 'x.example'));
});

// No name, a name with another spelling, a cut-off label, one past Unicode's end and one longer than DNS allows.
test.each(['xn--a', 'xn--zzzzzz', 'xn--acme-', 'xn--99999999', 'xn--', `xn--${'a'.repeat(60)}`])(
    'a label %p that stands for no name stays',
    (label) => {
        expect(cleanAddress(`zoe@${label}.com`)).toBe(`zoe@${addressDomain(`${label}.com`)}`);
    },
);

// Node's own decoder is the reference, which a browser doesn't have. It gives Cherokee in capitals, which no reference
// holds, so somebody there could neither sign in nor be shared with.
test('a domain in any script reads as Node reads it, in lower case, and makes a reference', () => {
    const scripts = [0xe0, 0x3b1, 0x430, 0x5d0, 0x915, 0x13a0, 0x3042, 0x4e00, 0xac00, 0x1f600];
    for (const first of scripts) {
        for (let size = 1; size <= 12; size++) {
            const letters = Array.from({ length: size }, (_, at) => String.fromCodePoint(first + ((at * 7) % 20)));
            const typed = `${letters.join('')}a-1${letters[0]}.example`;
            const domain = addressDomain(typed);
            const clean = `zoe@${(domainToUnicode(domain) || domain).toLowerCase()}`;
            expect(cleanAddress(`zoe@${domain}`)).toBe(clean);
            expect<string | undefined>(emailReference(`Zoe@${typed}`)).toBe(clean);
        }
    }
});

// Anyone can send these, in a mail or at sign-in, and folding one takes the server seconds. Coming back as typed shows
// that none was folded.
test.each([
    ['marks out of order', `a${String.fromCharCode(0x323, 0x301).repeat(1_000_000)}.com`],
    ['dots at the end', `acme.com${'.'.repeat(1_000_000)}`],
    ['hyphens', `xn--${'-'.repeat(1_000_000)}.com`],
    ['one encoded label', `xn--${'a'.repeat(1_000_000)}.com`],
    ['encoded labels', 'xn--mnchen-3ya.'.repeat(100_000)],
])('a domain longer than an address is not folded: %s', (_, domain) => {
    expect(addressDomain(`zoe@${domain}`) === domain).toBe(true);
    expect(cleanAddress(`Zoe@${domain}`) === `zoe@${domain}`).toBe(true);
    expect(memberAddress(`Zoe@${domain}`, '') === `zoe@${domain}`).toBe(true);
});

test.each(['bob@⑴acme.com', 'bob@acme\u037e.com', 'bob@...'])('%s folds into no address, so it is none', (typed) => {
    expect(parseEmailAddress(typed)).toBeNull();
});
