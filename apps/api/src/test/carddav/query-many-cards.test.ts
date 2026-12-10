import { afterEach, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test';
import { handleCardReport } from '../../lib/carddav/report';
import { CARD_BYTES_PER_CHUNK, CARDS_PER_CHUNK } from '../../lib/contacts/card-store';
import type { Contacts } from '../../lib/contacts/contacts';
import { getHome } from '../../lib/home';
import type { TestUser } from '../setup';
import { createTestUser, getTestContext } from '../setup';

// More cards than one chunk of the query's read holds, so a query spans several.
const CARD_COUNT = 250;

const fnCard = (uid: string, fn: string, note = '') =>
    `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nFN:${fn}\r\nN:${fn};;;;\r\n${note}END:VCARD\r\n`;

const queryBody = (value: string, limit?: number) =>
    new TextEncoder().encode(
        '<CARD:addressbook-query xmlns:D="DAV:" xmlns:CARD="urn:ietf:params:xml:ns:carddav">' +
            '<D:prop><D:getetag/><CARD:address-data/></D:prop>' +
            `<CARD:filter><CARD:prop-filter name="FN"><CARD:text-match match-type="contains">${value}</CARD:text-match></CARD:prop-filter></CARD:filter>` +
            (limit === undefined ? '' : `<CARD:limit><CARD:nresults>${limit}</CARD:nresults></CARD:limit>`) +
            '</CARD:addressbook-query>',
    );

async function bookOf(name: string): Promise<{ owner: TestUser; contacts: Contacts }> {
    await getTestContext();
    const owner = await createTestUser(`${name}-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Many');
    return { owner, contacts: (await getHome(owner.id)).contacts };
}

afterEach(() => {
    mock.restore();
});

describe('An addressbook-query over a large book', () => {
    let owner: TestUser;
    let contacts: Contacts;

    beforeAll(async () => {
        ({ owner, contacts } = await bookOf('many-cards'));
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

    test('reads no chunk past one that filled the limit', async () => {
        const firstChunk = (await contacts.listCards()).slice(0, CARDS_PER_CHUNK);
        // The book also holds the owner's own card, named by a uuid, so only a `card-<i>` uri counts.
        const inFirstChunk = firstChunk.filter(
            (card) => Number(/^card-(\d+)\.vcf$/.exec(card.uri)?.[1]) % 3 === 0,
        ).length;
        const reads = spyOn(contacts, 'getCards');

        const xml = await (await handleCardReport(contacts, owner.id, queryBody('match', inFirstChunk))).text();

        expect((xml.match(/<D:response>/g) ?? []).length).toBe(inFirstChunk);
        expect(reads).toHaveBeenCalledTimes(1);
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

describe('An addressbook-query over a book of large cards', () => {
    test('reads no more bytes at once than a chunk holds, and still answers every card', async () => {
        const { owner, contacts } = await bookOf('big-cards');
        const cardCount = 10;
        const note = `NOTE:${'x'.repeat(CARD_BYTES_PER_CHUNK / 4)}\r\n`;
        for (let i = 0; i < cardCount; i++) {
            const put = await contacts.putCard(`big-${i}.vcf`, fnCard(`big-${i}`, `Match ${i}`, note), {
                ifMatch: null,
                ifNoneMatch: '*',
            });
            expect(put.ok).toBe(true);
        }
        const getCards = contacts.getCards.bind(contacts);
        const readBytes: number[] = [];
        spyOn(contacts, 'getCards').mockImplementation(async (ids) => {
            const read = await getCards(ids);
            readBytes.push([...read.values()].reduce((sum, card) => sum + card.bytes.length, 0));
            return read;
        });

        const xml = await (await handleCardReport(contacts, owner.id, queryBody('match'))).text();

        expect((xml.match(/<D:response>/g) ?? []).length).toBe(cardCount);
        expect(readBytes.length).toBeGreaterThan(1);
        for (const bytes of readBytes) expect(bytes).toBeLessThanOrEqual(CARD_BYTES_PER_CHUNK);
    });
});
