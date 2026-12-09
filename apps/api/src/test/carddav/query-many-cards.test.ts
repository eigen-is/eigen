import { beforeAll, describe, expect, test } from 'bun:test';
import { handleCardReport } from '../../lib/carddav/report';
import type { Contacts } from '../../lib/contacts/contacts';
import { getHome } from '../../lib/home';
import type { TestUser } from '../setup';
import { createTestUser, getTestContext } from '../setup';

// More cards than one chunk of the query's read holds, so a query spans several.
const CARD_COUNT = 250;

const fnCard = (uid: string, fn: string) =>
    `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nFN:${fn}\r\nN:${fn};;;;\r\nEND:VCARD\r\n`;

const queryBody = (value: string, limit?: number) =>
    new TextEncoder().encode(
        '<CARD:addressbook-query xmlns:D="DAV:" xmlns:CARD="urn:ietf:params:xml:ns:carddav">' +
            '<D:prop><D:getetag/><CARD:address-data/></D:prop>' +
            `<CARD:filter><CARD:prop-filter name="FN"><CARD:text-match match-type="contains">${value}</CARD:text-match></CARD:prop-filter></CARD:filter>` +
            (limit === undefined ? '' : `<CARD:limit><CARD:nresults>${limit}</CARD:nresults></CARD:limit>`) +
            '</CARD:addressbook-query>',
    );

describe('An addressbook-query over a large book', () => {
    let owner: TestUser;
    let contacts: Contacts;

    beforeAll(async () => {
        await getTestContext();
        owner = await createTestUser(`many-cards-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Many');
        contacts = (await getHome(owner.id)).contacts;
        for (let i = 0; i < CARD_COUNT; i++) {
            const name = i % 3 === 0 ? `Match ${i}` : `Other ${i}`;
            const put = await contacts.putCard(`card-${i}.vcf`, fnCard(`uid-${i}`, name), {
                ifMatch: null,
                ifNoneMatch: '*',
            });
            expect(put.ok).toBe(true);
        }
    });

    test('answers every matching card, with its bytes, across the whole book', async () => {
        const xml = await (await handleCardReport(contacts, owner.id, queryBody('match'))).text();

        const hrefs = [...xml.matchAll(/<D:href>[^<]*\/(card-\d+\.vcf)<\/D:href>/g)].map((m) => m[1]).sort();
        const expected = Array.from({ length: CARD_COUNT }, (_, i) => i)
            .filter((i) => i % 3 === 0)
            .map((i) => `card-${i}.vcf`)
            .sort();
        expect(hrefs).toEqual(expected);
        expect(xml).toContain(fnCard('uid-249', 'Match 249'));
    });

    test('stops at the limit, also past the first chunk', async () => {
        const xml = await (await handleCardReport(contacts, owner.id, queryBody('match', 70))).text();

        expect((xml.match(/<D:response>/g) ?? []).length).toBe(70);
    });

    test('lets a timer fire before it answers', async () => {
        let fired = false;
        setImmediate(() => {
            fired = true;
        });

        await handleCardReport(contacts, owner.id, queryBody('match'));

        expect(fired).toBe(true);
    });
});
