import { beforeAll, describe, expect, test } from 'bun:test';
import { MAX_SEND_RECIPIENTS } from '@workspace/lib/constants/mail';
import type { AddressObject, EmailAddress } from '@workspace/lib/types/mail';
import {
    getServerConfig,
    isInternalAddress,
    isMemberDomainAddress,
    updateServerConfig,
} from '../../lib/config/server-config';
import { canonicalizeRecipients } from '../../lib/mail/recipients';
import { ensureServer, newDomain } from '../setup';
import { present } from '../wait-test-helpers';

// isInternalAddress reads the configured mail domain, written by the setup wizard.
beforeAll(async () => {
    await ensureServer();
});

// The preload runs setup.ts, which completes first-run setup with domain 'test.eigen.is' —
// that IS the mail domain in EVERY preloaded test run, unit-style included. Never 'localhost'.
describe('isInternalAddress', () => {
    const rows: [string, boolean][] = [
        ['alice@test.eigen.is', true],
        ['Alice@TEST.EIGEN.IS', true],
        ['bob@example.com', false],
        ['bob@xtest.eigen.is', false],
    ];

    test('matches the mail domain case-insensitively, on the @ boundary', () => {
        for (const [address, internal] of rows)
            expect([address, isInternalAddress(address)]).toEqual([address, internal]);
    });

    // Until a sign-in provider's domain is proven, the mail domain is the only member domain.
    test('isMemberDomainAddress answers alike while no other domain is proven', () => {
        for (const [address, internal] of rows) {
            expect([address, isMemberDomainAddress(address)]).toEqual([address, internal]);
        }
    });
});

describe('member domains', () => {
    test('a member domain matches an address in any case, and not its subdomains', async () => {
        const domain = newDomain();
        expect(isMemberDomainAddress(`jan@${domain}`)).toBe(false);
        await updateServerConfig({ memberDomains: { [domain]: true } });
        expect(isMemberDomainAddress(`Jan@${domain.toUpperCase()}`)).toBe(true);
        expect(isMemberDomainAddress(`jan@sub.${domain}`)).toBe(false);
    });

    test('two adds at once both land', async () => {
        const [first, second] = [newDomain(), newDomain()];
        await Promise.all([first, second].map((d) => updateServerConfig({ memberDomains: { [d]: true } })));
        const { memberDomains } = present(getServerConfig(), 'the server config');
        expect(Object.keys(memberDomains)).toEqual(expect.arrayContaining([first, second]));
    });
});

const addr = (value: EmailAddress[]): AddressObject => ({ value, text: '' });

describe('canonicalizeRecipients', () => {
    test('flattens nested RFC 2822 groups', () => {
        const out = canonicalizeRecipients({
            to: addr([
                {
                    name: 'Team',
                    group: [
                        { name: 'A', address: 'a@x.com' },
                        { name: '', group: [{ name: 'B', address: 'b@x.com' }] },
                    ],
                },
            ]),
        });
        expect(out.map((r) => r.address).sort()).toEqual(['a@x.com', 'b@x.com']);
    });
    test('drops entries with no address', () => {
        const out = canonicalizeRecipients({
            to: addr([{ name: 'No Address' }, { name: '', address: 'a@x.com' }]),
        });
        expect(out).toEqual([{ name: '', address: 'a@x.com', field: 'to' }]);
    });
    test('dedupes case-insensitively with to > cc > bcc precedence', () => {
        const out = canonicalizeRecipients({
            to: addr([{ name: '', address: 'A@x.com' }]),
            cc: addr([
                { name: '', address: 'a@X.com' },
                { name: '', address: 'c@x.com' },
            ]),
            bcc: addr([
                { name: '', address: 'C@x.com' },
                { name: '', address: 'd@x.com' },
            ]),
        });
        expect(out).toEqual([
            { name: '', address: 'A@x.com', field: 'to' },
            { name: '', address: 'c@x.com', field: 'cc' },
            { name: '', address: 'd@x.com', field: 'bcc' },
        ]);
    });
    test('rejects invalid addresses with 400', () => {
        expect(() => canonicalizeRecipients({ to: addr([{ name: '', address: 'not-an-email' }]) })).toThrow(
            'Invalid recipient',
        );
    });
    test('accepts dotless domains like @localhost', () => {
        const out = canonicalizeRecipients({ to: addr([{ name: '', address: 'dev@localhost' }]) });
        expect(out).toEqual([{ name: '', address: 'dev@localhost', field: 'to' }]);
    });
    test('accepts exactly MAX_SEND_RECIPIENTS', () => {
        const most = Array.from({ length: MAX_SEND_RECIPIENTS }, (_, i) => ({ name: '', address: `u${i}@x.com` }));
        expect(canonicalizeRecipients({ to: addr(most) })).toHaveLength(MAX_SEND_RECIPIENTS);
    });
    test('rejects more than MAX_SEND_RECIPIENTS with 400', () => {
        const many = Array.from({ length: MAX_SEND_RECIPIENTS + 1 }, (_, i) => ({ name: '', address: `u${i}@x.com` }));
        expect(() => canonicalizeRecipients({ to: addr(many) })).toThrow('at most');
    });
});
