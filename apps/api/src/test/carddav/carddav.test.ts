import { beforeAll, describe, expect, test } from 'bun:test';
import { CARD_MAX_BYTES } from '../../lib/contacts/card-store';
import { computeResourceEtag } from '../../lib/core';
import { encodePathSegment } from '../../lib/dav/href';
import { REPORT_DATA_BUDGET_BYTES } from '../../lib/dav/report-row';
import { getHome } from '../../lib/home';
import { davRequest } from '../dav-test-helpers';
import type { TestContext } from '../setup';
import { app, getTestContext } from '../setup';
import { present } from '../wait-test-helpers';

describe('CardDAV', () => {
    let ctx: TestContext;
    let userId: string;

    const propfind = (path: string, depth: string) =>
        davRequest('PROPFIND', path, { email: ctx.alice.user.email, headers: { Depth: depth } });

    const cardPathname = (uri: string) => `/dav/addressbooks/${userId}/contacts/${uri}`;

    const putCard = (uri: string, body: string, headers: Record<string, string> = {}) =>
        davRequest('PUT', cardPathname(uri), {
            email: ctx.alice.user.email,
            headers: { 'Content-Type': 'text/vcard; charset=utf-8', ...headers },
            body,
        });

    const getCard = (uri: string) => davRequest('GET', cardPathname(uri), { email: ctx.alice.user.email });

    const deleteCard = (uri: string, headers: Record<string, string> = {}) =>
        davRequest('DELETE', cardPathname(uri), { email: ctx.alice.user.email, headers });

    // A minimal well-formed 3.0 card; extra lines splice in unowned/grouped properties for the fidelity cases.
    const vcard = (uid: string, extra: string[] = []) =>
        `${['BEGIN:VCARD', 'VERSION:3.0', `UID:${uid}`, 'N:Doe;John;;;', 'FN:John Doe', ...extra, 'END:VCARD'].join('\r\n')}\r\n`;

    // The seeded self-card asserts X-EIGEN-ID = the account id in its bytes and no test PUTs another, so a byte
    // scan over the public read API finds exactly it (used only to pin the self-delete 403 mapping).
    const findSelfCardUri = async (): Promise<string> => {
        const contacts = (await getHome(userId)).contacts;
        for (const c of await contacts.listCards()) {
            const got = await contacts.getCard(c.uri);
            if (got && new TextDecoder().decode(got.bytes).includes(`X-EIGEN-ID:${userId}`)) return c.uri;
        }
        throw new Error('self card not found');
    };

    beforeAll(async () => {
        ctx = await getTestContext();
        userId = ctx.alice.user.id;
    });

    test('OPTIONS advertises both addressbook and calendar-access on /dav', async () => {
        const res = await app.handle(new Request('http://localhost/dav/', { method: 'OPTIONS' }));
        expect([200, 204]).toContain(res.status);
        const dav = res.headers.get('DAV');
        expect(dav).toContain('addressbook');
        expect(dav).toContain('calendar-access');
    });

    test('OPTIONS on /webdav stays class 1, 2 (no calendar-access)', async () => {
        const res = await app.handle(new Request('http://localhost/webdav', { method: 'OPTIONS' }));
        expect([200, 204]).toContain(res.status);
        const dav = res.headers.get('DAV');
        expect(dav).toBe('1, 2');
        expect(dav).not.toContain('calendar-access');
    });

    test('PROPFIND principals carries addressbook-home-set and calendar-home-set', async () => {
        const res = await propfind(`/dav/principals/${userId}/`, '0');
        expect(res.status).toBe(207);
        const xml = await res.text();
        expect(xml).toContain('addressbook-home-set');
        expect(xml).toContain(`/dav/addressbooks/${userId}/`);
        // Blast-radius: the shared principal still serves the calendar surface.
        expect(xml).toContain('calendar-home-set');
    });

    test('PROPFIND addressbook home Depth:1 lists the single book', async () => {
        const res = await propfind(`/dav/addressbooks/${userId}/`, '1');
        expect(res.status).toBe(207);
        const xml = await res.text();
        expect(xml).toContain(`/dav/addressbooks/${userId}/contacts/`);
        expect(xml).toContain('Addressbooks');
    });

    test('PROPFIND book Depth:0 exposes the collection props', async () => {
        const res = await propfind(`/dav/addressbooks/${userId}/contacts/`, '0');
        expect(res.status).toBe(207);
        const xml = await res.text();
        expect(xml).toContain('supported-report-set');
        expect(xml).toContain('getctag');
        expect(xml).toContain('max-resource-size');
        expect(xml).toContain('5242880');
        expect(xml).toContain('supported-address-data');
        // Generation-stamped token: urn:eigen:sync:<syncGen>-<ctag>.
        expect(xml).toMatch(/urn:eigen:sync:\d+-\d+/);
    });

    // Apple's AddressBook derives per-source editability from DAV permission props; without them it
    // treats existing cards as read-only and saves every edit as a NEW card (fresh UID) — the
    // duplicate-on-edit class debugged on the wire 2026-08-18.
    test('home and book advertise write privileges and ownership', async () => {
        for (const [path, depth] of [
            [`/dav/addressbooks/${userId}/`, '1'],
            [`/dav/addressbooks/${userId}/contacts/`, '0'],
        ] as const) {
            const res = await propfind(path, depth);
            const xml = await res.text();
            expect(xml).toContain('<D:current-user-privilege-set><D:privilege><D:all/></D:privilege>');
            expect(xml).toContain(`<D:owner><D:href>/dav/principals/${userId}/</D:href></D:owner>`);
        }
    });

    test('PROPFIND book Depth:1 lists the seeded self-card with a quoted etag', async () => {
        const res = await propfind(`/dav/addressbooks/${userId}/contacts/`, '1');
        expect(res.status).toBe(207);
        const xml = await res.text();
        expect(xml).toContain(`/dav/addressbooks/${userId}/contacts/`);
        expect(xml).toContain('.vcf');
        expect(xml).toMatch(/<D:getetag>"[^"]+"<\/D:getetag>/);
    });

    test('PROPFIND an unknown book segment is 404', async () => {
        const res = await propfind(`/dav/addressbooks/${userId}/nope/`, '0');
        expect(res.status).toBe(404);
    });

    test('PROPFIND with more than two path segments is 400', async () => {
        const res = await propfind(`/dav/addressbooks/${userId}/contacts/x.vcf/extra`, '0');
        expect(res.status).toBe(400);
    });

    test('PROPFIND with malformed percent-encoding is 400', async () => {
        const res = await propfind(`/dav/addressbooks/${userId}/contacts/%zz.vcf`, '0');
        expect(res.status).toBe(400);
    });

    describe('PROPFIND honors the requested prop list', () => {
        // A seeded card whose href/etag every prop-list case below reads.
        const propUri = 'carddav-proplist.vcf';
        let propEtag: string;

        const propfindCard = (body: string, headers: Record<string, string> = {}) =>
            davRequest('PROPFIND', cardPathname(propUri), {
                email: ctx.alice.user.email,
                headers: { Depth: '0', ...headers },
                body,
            });

        beforeAll(async () => {
            const putRes = await putCard(propUri, vcard('carddav-proplist@eigen'));
            expect(putRes.status).toBe(201);
            propEtag = putRes.headers.get('ETag') ?? '';
        });

        test('a body requesting only getetag drops getcontenttype from the member row', async () => {
            const res = await propfindCard(
                `<?xml version="1.0"?><D:propfind xmlns:D="DAV:"><D:prop><D:getetag/></D:prop></D:propfind>`,
            );
            expect(res.status).toBe(207);
            const xml = await res.text();
            expect(xml).toContain(`<D:getetag>${propEtag}</D:getetag>`);
            expect(xml).not.toContain('getcontenttype');
            expect(xml).not.toContain('resourcetype');
        });

        test('getetag + resourcetype + an unknown prop split into 200 and 404 propstats', async () => {
            const res = await propfindCard(
                `<?xml version="1.0"?><D:propfind xmlns:D="DAV:" xmlns:X="urn:example:x"><D:prop><D:getetag/><D:resourcetype/><X:frobnicate/></D:prop></D:propfind>`,
            );
            expect(res.status).toBe(207);
            const xml = await res.text();
            expect(xml).toContain(`<D:getetag>${propEtag}</D:getetag>`);
            expect(xml).toContain('<D:resourcetype/>');
            expect(xml).toContain('404 Not Found');
            expect(xml).toContain('frobnicate');
            expect(xml).toContain('urn:example:x');
        });

        test('Brief:t suppresses the 404 propstat', async () => {
            const res = await propfindCard(
                `<?xml version="1.0"?><D:propfind xmlns:D="DAV:" xmlns:X="urn:example:x"><D:prop><D:getetag/><X:frobnicate/></D:prop></D:propfind>`,
                { Brief: 't' },
            );
            const xml = await res.text();
            expect(xml).toContain(`<D:getetag>${propEtag}</D:getetag>`);
            expect(xml).not.toContain('404');
        });

        test('Prefer:return=minimal suppresses the 404 propstat', async () => {
            const res = await propfindCard(
                `<?xml version="1.0"?><D:propfind xmlns:D="DAV:" xmlns:X="urn:example:x"><D:prop><D:getetag/><X:frobnicate/></D:prop></D:propfind>`,
                { Prefer: 'return=minimal' },
            );
            const xml = await res.text();
            expect(xml).toContain(`<D:getetag>${propEtag}</D:getetag>`);
            expect(xml).not.toContain('404');
        });

        test('a bodyless PROPFIND still serves allprop, now with the member resourcetype', async () => {
            const res = await propfindCard('');
            expect(res.status).toBe(207);
            const xml = await res.text();
            expect(xml).toContain(`<D:getetag>${propEtag}</D:getetag>`);
            expect(xml).toContain('getcontenttype');
            expect(xml).toContain('<D:resourcetype/>');
        });

        test('a collection row honors a subset request', async () => {
            const res = await davRequest('PROPFIND', `/dav/addressbooks/${userId}/contacts/`, {
                email: ctx.alice.user.email,
                headers: { Depth: '0' },
                body: `<?xml version="1.0"?><D:propfind xmlns:D="DAV:"><D:prop><D:displayname/></D:prop></D:propfind>`,
            });
            expect(res.status).toBe(207);
            const xml = await res.text();
            expect(xml).toContain('<D:displayname>Contacts</D:displayname>');
            expect(xml).not.toContain('getctag');
            expect(xml).not.toContain('supported-report-set');
        });

        // The props that fixed the macOS duplicate-on-edit class (2026-08-18) — a named request must serve them.
        test('a named PROPFIND requesting current-user-privilege-set and owner returns both', async () => {
            const res = await davRequest('PROPFIND', `/dav/addressbooks/${userId}/contacts/`, {
                email: ctx.alice.user.email,
                headers: { Depth: '0' },
                body: `<?xml version="1.0"?><D:propfind xmlns:D="DAV:"><D:prop><D:current-user-privilege-set/><D:owner/></D:prop></D:propfind>`,
            });
            expect(res.status).toBe(207);
            const xml = await res.text();
            expect(xml).toContain('<D:current-user-privilege-set>');
            expect(xml).toContain('<D:all/>');
            expect(xml).toContain(`<D:owner><D:href>/dav/principals/${userId}/</D:href></D:owner>`);
        });

        test('a requested prop with a non-well-formed name makes the body a 400', async () => {
            const res = await propfindCard(
                `<?xml version="1.0"?><D:propfind xmlns:D="DAV:"><D:prop><D:getetag/><a<b xmlns="urn:x"/></D:prop></D:propfind>`,
            );
            expect(res.status).toBe(400);
        });

        test('a requested prop in no namespace is echoed in no namespace', async () => {
            const res = await propfindCard(
                `<?xml version="1.0"?><D:propfind xmlns:D="DAV:"><D:prop><D:getetag/><getetag/></D:prop></D:propfind>`,
            );
            expect(res.status).toBe(207);
            expect(await res.text()).toMatch(
                /<getetag xmlns=""\/><\/D:prop><D:status>HTTP\/1.1 404 Not Found<\/D:status>/,
            );
        });
    });

    test('MKCOL under the addressbook tree is forbidden', async () => {
        const res = await davRequest('MKCOL', `/dav/addressbooks/${userId}/newbook/`, { email: ctx.alice.user.email });
        expect(res.status).toBe(403);
    });

    test('MKADDRESSBOOK is forbidden — one fixed book per user', async () => {
        const res = await davRequest('MKADDRESSBOOK', `/dav/addressbooks/${userId}/newbook/`, {
            email: ctx.alice.user.email,
        });
        expect(res.status).toBe(403);
    });

    test('unauthenticated request carries the neutral DAV realm', async () => {
        const res = await app.handle(
            new Request(`http://localhost/dav/addressbooks/${userId}/`, { method: 'PROPFIND' }),
        );
        expect(res.status).toBe(401);
        expect(res.headers.get('WWW-Authenticate')).toBe('Basic realm="Eigen DAV"');
    });

    test('cross-user access is denied', async () => {
        const res = await davRequest('PROPFIND', `/dav/addressbooks/${ctx.bob.user.id}/`, {
            email: ctx.alice.user.email,
            headers: { Depth: '1' },
        });
        expect(res.status).toBe(403);
    });

    test('a cross-user PUT (bob writing into alice’s book) is denied 403', async () => {
        const uid = crypto.randomUUID();
        const res = await davRequest('PUT', cardPathname(`${uid}.vcf`), {
            email: ctx.bob.user.email,
            headers: { 'Content-Type': 'text/vcard; charset=utf-8', 'If-None-Match': '*' },
            body: vcard(uid),
        });
        expect(res.status).toBe(403);
    });

    // --- Resource GET / PUT / DELETE — these pin the store-result → HTTP-status mapping and the
    // byte-identity contract, not the store logic proven in carddav-store.test.ts. ---

    test('PUT then GET returns byte-identical bytes with a matching quoted etag', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        // X-props, a grouped item1.EMAIL + item1.X-ABLabel, and a folded NOTE — the fidelity the store keeps verbatim.
        const body =
            `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nN:Hopper;Grace;;;\r\nFN:Grace Hopper\r\n` +
            `item1.EMAIL;TYPE=INTERNET:grace@example.org\r\nitem1.X-ABLabel:_$!<Work>!$_\r\n` +
            `X-SOCIALPROFILE;type=twitter:https://twitter.com/example\r\n` +
            `NOTE:a folded note that runs on for more than seventy five octets to force a co\r\n ntinuation line\r\nEND:VCARD\r\n`;

        const putRes = await putCard(uri, body, { 'If-None-Match': '*' });
        expect(putRes.status).toBe(201);
        const etag = putRes.headers.get('ETag');
        expect(etag).toMatch(/^"[^"]+"$/);
        expect(putRes.headers.get('Location')).toBe(`/dav/addressbooks/${userId}/contacts/${uri}`);

        const getRes = await getCard(uri);
        expect(getRes.status).toBe(200);
        expect(getRes.headers.get('Content-Type')).toBe('text/vcard; charset=utf-8');
        expect(await getRes.text()).toBe(body);
        // Body and validator are one row by construction: both validators hash the stored bytes.
        expect(getRes.headers.get('ETag')).toBe(etag);
        expect(etag).toBe(`"${computeResourceEtag(new TextEncoder().encode(body))}"`);
    });

    test('a stale If-None-Match: * with the bytes already stored is 412, not an unchanged success', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        expect((await putCard(uri, vcard(uid), { 'If-None-Match': '*' })).status).toBe(201);
        expect((await putCard(uri, vcard(uid), { 'If-None-Match': '*' })).status).toBe(412);
    });

    test('GET under an unknown book segment is 404 even for an existing card', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        expect((await putCard(uri, vcard(uid), { 'If-None-Match': '*' })).status).toBe(201);
        const res = await davRequest('GET', `/dav/addressbooks/${userId}/bogus/${uri}`, {
            email: ctx.alice.user.email,
        });
        expect(res.status).toBe(404);
    });

    test('a second PUT without preconditions updates in place with 204 and a fresh etag', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        const created = await putCard(uri, vcard(uid, ['EMAIL:one@example.org']), { 'If-None-Match': '*' });
        expect(created.status).toBe(201);
        const firstEtag = created.headers.get('ETag');

        const updated = await putCard(uri, vcard(uid, ['EMAIL:two@example.org']));
        expect(updated.status).toBe(204);
        const secondEtag = updated.headers.get('ETag');
        expect(secondEtag).toMatch(/^"[^"]+"$/);
        expect(secondEtag).not.toBe(firstEtag);
    });

    test('If-None-Match: * against an existing card maps to 412', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        await putCard(uri, vcard(uid), { 'If-None-Match': '*' });
        const res = await putCard(uri, vcard(uid, ['EMAIL:x@example.org']), { 'If-None-Match': '*' });
        expect(res.status).toBe(412);
    });

    test('a stale If-Match maps to 412', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        await putCard(uri, vcard(uid), { 'If-None-Match': '*' });
        const res = await putCard(uri, vcard(uid, ['EMAIL:x@example.org']), { 'If-Match': '"deadbeef"' });
        expect(res.status).toBe(412);
    });

    test('If-Match: * against an existing card succeeds (RFC 7232 exists check)', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        await putCard(uri, vcard(uid), { 'If-None-Match': '*' });
        const res = await putCard(uri, vcard(uid, ['EMAIL:x@example.org']), { 'If-Match': '*' });
        expect(res.status).toBe(204);
    });

    test('a second uri claiming an owned UID is 409 no-uid-conflict naming the holder', async () => {
        const uid = crypto.randomUUID();
        // The holder's name carries an @ — pchar-legal, so its href quotes it raw like every other href the
        // CardDAV layer emits, proving the conflict href goes through the same encoder.
        const holder = `h${crypto.randomUUID().replace(/-/g, '')}@x.vcf`;
        expect((await putCard(holder.replace('@', '%40'), vcard(uid), { 'If-None-Match': '*' })).status).toBe(201);

        const res = await putCard(`${crypto.randomUUID()}.vcf`, vcard(uid), { 'If-None-Match': '*' });
        expect(res.status).toBe(409);
        const xml = await res.text();
        expect(xml).toContain(
            `<CARD:no-uid-conflict><D:href>/dav/addressbooks/${userId}/contacts/${holder}</D:href></CARD:no-uid-conflict>`,
        );
        expect(xml).not.toContain('%40');
    });

    test('changing the UID of a stored card is a bare 409 no-uid-conflict', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        expect((await putCard(uri, vcard(uid), { 'If-None-Match': '*' })).status).toBe(201);

        const res = await putCard(uri, vcard(crypto.randomUUID()));
        expect(res.status).toBe(409);
        const xml = await res.text();
        expect(xml).toContain('<CARD:no-uid-conflict/>');
        expect(xml).not.toContain('D:href');
    });

    test('a UID change onto a UID another card holds names that card', async () => {
        const held = crypto.randomUUID();
        const holder = `${held}.vcf`;
        expect((await putCard(holder, vcard(held), { 'If-None-Match': '*' })).status).toBe(201);
        const mine = crypto.randomUUID();
        expect((await putCard(`${mine}.vcf`, vcard(mine), { 'If-None-Match': '*' })).status).toBe(201);

        const res = await putCard(`${mine}.vcf`, vcard(held));
        expect(res.status).toBe(409);
        expect(await res.text()).toContain(`<D:href>/dav/addressbooks/${userId}/contacts/${holder}</D:href>`);
    });

    test('a card with no UID maps to 400', async () => {
        const body = 'BEGIN:VCARD\r\nVERSION:3.0\r\nN:No;Uid;;;\r\nFN:No Uid\r\nEND:VCARD\r\n';
        const res = await putCard(`${crypto.randomUUID()}.vcf`, body, { 'If-None-Match': '*' });
        expect(res.status).toBe(400);
    });

    test('a PUT carrying a raw C0 control character maps to 400 and stores nothing', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        // A BEL (0x07) inside a NOTE value: stored verbatim it would make every full-book REPORT invalid XML
        // client-side, so the parse seam rejects it as a bad card rather than accepting it.
        const body = vcard(uid, [`NOTE:before${String.fromCharCode(7)}after`]);
        expect((await putCard(uri, body, { 'If-None-Match': '*' })).status).toBe(400);
        expect((await getCard(uri)).status).toBe(404);
    });

    test('an oversize PUT maps to 413 max-resource-size', async () => {
        const uid = crypto.randomUUID();
        const prefix = `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nFN:Big\r\nNOTE:`;
        const suffix = '\r\nEND:VCARD\r\n';
        const pad = CARD_MAX_BYTES + 1 - Buffer.byteLength(prefix) - Buffer.byteLength(suffix);
        const res = await putCard(`${uid}.vcf`, prefix + 'a'.repeat(pad) + suffix, { 'If-None-Match': '*' });
        expect(res.status).toBe(413);
        expect(await res.text()).toContain('max-resource-size');
    });

    test('traversal and malformed resource names map to 400 and store nothing', async () => {
        const names = [
            '..%2Fx.vcf', // decodes to ../x.vcf
            '.hidden.vcf', // leading dot
            'a%2Fb.vcf', // decodes to a/b.vcf
            `${'x'.repeat(300)}.vcf`, // over the 200-char cap
            'x.VCF', // uppercase suffix
            'x%0A.vcf', // embedded control character
            '%zz.vcf', // malformed percent-escape (rejected before decode)
        ];
        for (const name of names) {
            const res = await putCard(name, vcard(crypto.randomUUID()), { 'If-None-Match': '*' });
            expect(res.status).toBe(400);
        }
        const uris = (await (await getHome(userId)).contacts.listCards()).map((c) => c.uri);
        expect(uris).not.toContain('../x.vcf');
        expect(uris).not.toContain('a/b.vcf');
    });

    test('a %40-encoded @ in a card name round-trips through PUT and GET and its Location is emitted raw', async () => {
        // Inbound decodes A%40B.vcf to the stored uri A@B.vcf; @ is pchar-legal (RFC 3986), so the Location the
        // PUT hands back carries the @ raw, never re-encoded to %40.
        const uid = crypto.randomUUID();
        const putRes = await putCard('A%40B.vcf', vcard(uid), { 'If-None-Match': '*' });
        expect(putRes.status).toBe(201);
        expect(putRes.headers.get('Location')).toBe(`/dav/addressbooks/${userId}/contacts/A@B.vcf`);

        const getRes = await getCard('A%40B.vcf');
        expect(getRes.status).toBe(200);
        expect(await getRes.text()).toBe(vcard(uid));
    });

    test('an accented card name round-trips, and its decomposed spelling finds the same row', async () => {
        // The stored name is the composed one, so the emitted href is its percent-encoded form and the NFD
        // spelling a macOS client sends folds onto the same row rather than creating a second resource.
        const uid = crypto.randomUUID();
        const nfc = encodeURIComponent('café.vcf');
        const nfd = encodeURIComponent('café.vcf'.normalize('NFD'));

        const putRes = await putCard(nfc, vcard(uid), { 'If-None-Match': '*' });
        expect(putRes.status).toBe(201);
        expect(putRes.headers.get('Location')).toBe(`/dav/addressbooks/${userId}/contacts/${nfc}`);

        const composed = await getCard(nfc);
        expect(composed.status).toBe(200);
        expect(await composed.text()).toBe(vcard(uid));

        const decomposed = await getCard(nfd);
        expect(decomposed.status).toBe(200);
        expect(await decomposed.text()).toBe(vcard(uid));
    });

    // A card name may carry accents but never a separator or a space, so the emitted-href encoder is proven
    // directly: pchar-legal chars stay raw, the rest still percent-encode. This pins that the @ flip narrowed
    // the escaped set, it did not disable it.
    test('the shared href encoder leaves pchar-legal chars raw but still encodes the rest', () => {
        expect(encodePathSegment('A@B.vcf')).toBe('A@B.vcf');
        expect(encodePathSegment("a:b+c,d;e=f&g$h!i'j(k)l*m")).toBe("a:b+c,d;e=f&g$h!i'j(k)l*m");
        expect(encodePathSegment('a b.vcf')).toBe('a%20b.vcf');
        expect(encodePathSegment('a/b.vcf')).toBe('a%2Fb.vcf');
    });

    test('a 4.0 Thunderbird-shaped PUT is stored and served as 3.0', async () => {
        const sharp = (await import('sharp')).default;
        const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 12, g: 34, b: 56 } } })
            .jpeg()
            .toBuffer();
        const b64 = jpeg.toString('base64');
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        const body = `BEGIN:VCARD\r\nVERSION:4.0\r\nUID:${uid}\r\nN:Tesla;Nikola;;;\r\nFN:Nikola Tesla\r\nPHOTO:data:image/jpeg;base64,${b64}\r\nEND:VCARD\r\n`;

        const putRes = await putCard(uri, body, { 'If-None-Match': '*' });
        expect(putRes.status).toBe(201);
        // The server did not store what the client sent, so the create carries no validator (RFC 4918 § 9.7.2)
        // and the client's next fetch is what hands it the 3.0 revision.
        expect(putRes.headers.get('ETag')).toBeNull();

        const getRes = await getCard(uri);
        expect(getRes.status).toBe(200);
        const stored = await getRes.text();
        expect(stored).not.toBe(body);
        expect(stored).toContain('VERSION:3.0');
        expect(stored).toContain('PHOTO;ENCODING=b');
        expect(getRes.headers.get('ETag')).toBe(`"${computeResourceEtag(new TextEncoder().encode(stored))}"`);
    });

    test('DELETE removes a card and a subsequent GET is 404', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        await putCard(uri, vcard(uid), { 'If-None-Match': '*' });

        const del = await deleteCard(uri);
        expect(del.status).toBe(204);
        expect((await getCard(uri)).status).toBe(404);
    });

    test('DELETE of an unknown card is 404 (DAV DELETE is not idempotent)', async () => {
        const res = await deleteCard(`${crypto.randomUUID()}.vcf`);
        expect(res.status).toBe(404);
    });

    test('DELETE with a stale If-Match maps to 412', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        await putCard(uri, vcard(uid), { 'If-None-Match': '*' });
        const res = await deleteCard(uri, { 'If-Match': '"deadbeef"' });
        expect(res.status).toBe(412);
    });

    test('DELETE of the seeded self card maps to 403', async () => {
        const res = await deleteCard(await findSelfCardUri());
        expect(res.status).toBe(403);
    });

    // --- REPORTs: addressbook-multiget + generation-stamped sync-collection + addressbook-query filtering.
    // These pin the multiget byte-identity, the two CalDAV sync bugs the design must not inherit (a future
    // token stalling the client; a recreated href listed as both 200 and 404), and the match-only query
    // contract (RFC 6352 § 8.6 — only matching cards come back). ---

    const report = (body: string) =>
        davRequest('REPORT', `/dav/addressbooks/${userId}/contacts/`, {
            email: ctx.alice.user.email,
            headers: { 'Content-Type': 'application/xml', Depth: '1' },
            body,
        });

    const cardHref = (uri: string) => `/dav/addressbooks/${userId}/contacts/${uri}`;

    const multigetBody = (hrefs: string[], wantData = true) =>
        `<?xml version="1.0" encoding="utf-8"?>\n` +
        `<CARD:addressbook-multiget xmlns:D="DAV:" xmlns:CARD="urn:ietf:params:xml:ns:carddav">\n` +
        `<D:prop><D:getetag/>${wantData ? '<CARD:address-data/>' : ''}</D:prop>\n` +
        `${hrefs.map((h) => `<D:href>${h}</D:href>`).join('\n')}\n` +
        `</CARD:addressbook-multiget>`;

    const syncBody = (token?: string) =>
        `<?xml version="1.0" encoding="utf-8"?>\n` +
        `<D:sync-collection xmlns:D="DAV:">\n` +
        `${token === undefined ? '<D:sync-token/>' : `<D:sync-token>${token}</D:sync-token>`}\n` +
        `<D:prop><D:getetag/></D:prop>\n` +
        `</D:sync-collection>`;

    // The <D:sync-token> the server appends after the responses (urn:eigen:sync:<syncGen>-<ctag>).
    const syncTokenOf = (xml: string) => present(xml.match(/<D:sync-token>([^<]+)<\/D:sync-token>/), 'a match')[1];

    test('an address-data REPORT serves up to its byte budget and lists the rest by etag alone', async () => {
        const padding = 'x'.repeat(4_000_000);
        const count = Math.ceil(REPORT_DATA_BUDGET_BYTES / 4_000_000) + 1;
        const uris: string[] = [];
        for (let i = 0; i < count; i++) {
            const uid = crypto.randomUUID();
            const uri = `${uid}.vcf`;
            expect((await putCard(uri, vcard(uid, [`NOTE:${padding}`]), { 'If-None-Match': '*' })).status).toBe(201);
            uris.push(uri);
        }

        const res = await report(multigetBody(uris.map(cardHref)));
        expect(res.status).toBe(207);
        const xml = await res.text();
        // Every card is still named; the ones past the budget carry their data as a 404 prop, so a client sees
        // them and multigets them instead of losing them. Both halves are asserted: a budget that serves
        // nothing, or spends nothing, would answer this REPORT too.
        expect((xml.match(/<D:response>/g) ?? []).length).toBe(count);
        const served = (xml.match(/<CARD:address-data>/g) ?? []).length;
        const withheld = (xml.match(/<CARD:address-data\/>/g) ?? []).length;
        expect(served).toBeGreaterThan(0);
        expect(withheld).toBeGreaterThan(0);
        expect(served + withheld).toBe(count);
        expect(xml.length).toBeLessThan(REPORT_DATA_BUDGET_BYTES);
    });

    test('a card deleted after its href was learned is a 404 row in a multiget, never a 200 without its data', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        expect((await putCard(uri, vcard(uid), { 'If-None-Match': '*' })).status).toBe(201);
        expect((await deleteCard(uri)).status).toBe(204);

        const xml = await (await report(multigetBody([cardHref(uri)]))).text();
        expect(xml).toContain('<D:status>HTTP/1.1 404 Not Found</D:status>');
        expect(xml).not.toContain('<CARD:address-data>');
    });

    test('addressbook-multiget returns address-data for existing hrefs and a 404 row for a missing one', async () => {
        const uidA = crypto.randomUUID();
        const uidB = crypto.randomUUID();
        const uriA = `${uidA}.vcf`;
        const uriB = `${uidB}.vcf`;
        const bodyA = vcard(uidA, ['EMAIL:a@example.org']);
        const bodyB = vcard(uidB, ['EMAIL:b@example.org']);
        expect((await putCard(uriA, bodyA, { 'If-None-Match': '*' })).status).toBe(201);
        expect((await putCard(uriB, bodyB, { 'If-None-Match': '*' })).status).toBe(201);
        const missing = `${crypto.randomUUID()}.vcf`;

        const res = await report(multigetBody([cardHref(uriA), cardHref(uriB), cardHref(missing)]));
        expect(res.status).toBe(207);
        const xml = await res.text();
        // address-data is XML-escaped, but these bodies carry no XML-special chars, so they appear verbatim.
        expect(xml).toContain(bodyA);
        expect(xml).toContain(bodyB);
        expect(xml).toContain(cardHref(missing));
        expect(xml).toContain('404 Not Found');
    });

    test('addressbook-multiget escapes the XML-special characters of a card it serves', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        expect(
            (await putCard(uri, vcard(uid, ['ORG:Smith & Co', 'NOTE:a <b> note']), { 'If-None-Match': '*' })).status,
        ).toBe(201);

        const xml = await (await report(multigetBody([cardHref(uri)]))).text();
        expect(xml).toContain('ORG:Smith &amp; Co\r\nNOTE:a &lt;b&gt; note');
        expect(xml).not.toContain('Smith & Co');
    });

    test('addressbook-multiget resolves a %40-encoded href and emits the @ raw', async () => {
        const uid = crypto.randomUUID();
        const body = vcard(uid);
        // P%40Q.vcf decodes to P@Q.vcf — the server percent-decodes before matching and emits the @ raw, since @
        // is pchar-legal (RFC 3986); the %40 form must not leak back into the emitted href.
        expect((await putCard('P%40Q.vcf', body, { 'If-None-Match': '*' })).status).toBe(201);

        const res = await report(multigetBody([cardHref('P%40Q.vcf')]));
        expect(res.status).toBe(207);
        const xml = await res.text();
        expect(xml).toContain(body);
        expect(xml).toContain(cardHref('P@Q.vcf'));
        expect(xml).not.toContain('P%40Q.vcf');
    });

    test('addressbook-multiget without address-data returns etags only', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        expect((await putCard(uri, vcard(uid), { 'If-None-Match': '*' })).status).toBe(201);

        const res = await report(multigetBody([cardHref(uri)], false));
        expect(res.status).toBe(207);
        const xml = await res.text();
        expect(xml).toContain('<D:getetag>');
        expect(xml).not.toContain('address-data');
    });

    test('addressbook-multiget with more than 500 hrefs is 400', async () => {
        const hrefs = Array.from({ length: 501 }, () => cardHref(`${crypto.randomUUID()}.vcf`));
        const res = await report(multigetBody(hrefs));
        expect(res.status).toBe(400);
    });

    test('a REPORT body over 1 MiB is 413 before parsing', async () => {
        const res = await report('a'.repeat(1_048_577));
        expect(res.status).toBe(413);
    });

    test('addressbook-multiget collapses a repeated href to a single response element', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        expect((await putCard(uri, vcard(uid), { 'If-None-Match': '*' })).status).toBe(201);

        // The same resource listed three times must yield exactly one <D:response> — a client expects
        // per-resource rows, and assembling one address-data body per duplicate is the aggregate-bytes
        // amplification this dedupe closes.
        const res = await report(multigetBody([cardHref(uri), cardHref(uri), cardHref(uri)]));
        expect(res.status).toBe(207);
        const xml = await res.text();
        expect((xml.match(/<D:response>/g) ?? []).length).toBe(1);
    });

    test('addressbook-multiget collapses an NFD href and its NFC twin into one row', async () => {
        // macOS clients spell the same name decomposed in a URL, so the dedupe key folds the Unicode form:
        // one resource must never take two rows of one response (a stored name is ASCII, so both 404).
        const base = `cafe\u0301-${crypto.randomUUID()}.vcf`;
        const res = await report(multigetBody([cardHref(base), cardHref(base.normalize('NFC'))]));
        expect(res.status).toBe(207);
        const xml = await res.text();
        expect((xml.match(/<D:response>/g) ?? []).length).toBe(1);
    });

    test('addressbook-multiget collapses a repeated missing href to a single 404 row', async () => {
        const missing = `${crypto.randomUUID()}.vcf`;
        const res = await report(multigetBody([cardHref(missing), cardHref(missing)]));
        expect(res.status).toBe(207);
        const xml = await res.text();
        expect((xml.match(/<D:response>/g) ?? []).length).toBe(1);
        expect(xml).toContain('404 Not Found');
    });

    test('a REPORT with an unknown root element is 400', async () => {
        const body =
            `<?xml version="1.0" encoding="utf-8"?>\n` +
            `<D:not-a-real-report xmlns:D="DAV:"><D:prop><D:getetag/></D:prop></D:not-a-real-report>`;
        expect((await report(body)).status).toBe(400);
    });

    test('a REPORT root outside its namespace is 400', async () => {
        const href = `<D:href>${cardHref('any.vcf')}</D:href>`;
        for (const body of [
            `<F:addressbook-multiget xmlns:F="urn:foreign" xmlns:D="DAV:"><D:prop><D:getetag/></D:prop>${href}</F:addressbook-multiget>`,
            `<F:addressbook-query xmlns:F="urn:foreign" xmlns:D="DAV:" xmlns:CARD="urn:ietf:params:xml:ns:carddav"><D:prop><D:getetag/></D:prop><CARD:filter><CARD:prop-filter name="FN"/></CARD:filter></F:addressbook-query>`,
            `<F:sync-collection xmlns:F="urn:foreign" xmlns:D="DAV:"><D:sync-token/><D:prop><D:getetag/></D:prop></F:sync-collection>`,
        ]) {
            expect((await report(body)).status).toBe(400);
        }
    });

    test('sync-collection without a token lists all cards and a generation-stamped token', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        expect((await putCard(uri, vcard(uid), { 'If-None-Match': '*' })).status).toBe(201);

        const res = await report(syncBody());
        expect(res.status).toBe(207);
        const xml = await res.text();
        expect(xml).toContain(cardHref(uri));
        expect(syncTokenOf(xml)).toMatch(/^urn:eigen:sync:\d+-\d+$/);
    });

    test('sync-collection from a prior token returns exactly the card changed since it', async () => {
        const uidA = crypto.randomUUID();
        const uriA = `${uidA}.vcf`;
        expect((await putCard(uriA, vcard(uidA), { 'If-None-Match': '*' })).status).toBe(201);
        const token = syncTokenOf(await (await report(syncBody())).text());

        const uidB = crypto.randomUUID();
        const uriB = `${uidB}.vcf`;
        expect((await putCard(uriB, vcard(uidB), { 'If-None-Match': '*' })).status).toBe(201);

        const xml = await (await report(syncBody(token))).text();
        expect(xml).toContain(cardHref(uriB));
        expect(xml).not.toContain(cardHref(uriA));
    });

    test('sync-collection reports a deleted card as a 404 row', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        expect((await putCard(uri, vcard(uid), { 'If-None-Match': '*' })).status).toBe(201);
        const token = syncTokenOf(await (await report(syncBody())).text());

        expect((await deleteCard(uri)).status).toBe(204);

        const xml = await (await report(syncBody(token))).text();
        expect(xml).toContain(cardHref(uri));
        expect(xml).toContain('404 Not Found');
    });

    test('sync-collection surfaces a refused self-delete as a 200 row so an ignoring client re-converges', async () => {
        const selfUri = await findSelfCardUri();
        const before = present(await (await getHome(userId)).contacts.getCardMeta(selfUri), 'the card').etag;
        const token = syncTokenOf(await (await report(syncBody())).text());

        expect((await deleteCard(selfUri)).status).toBe(403);

        const xml = await (await report(syncBody(token))).text();
        // The refused delete lists the self card as an unchanged 200 (its quoted content-hash etag), never a 404.
        expect(xml).toContain(cardHref(selfUri));
        expect(xml).toContain(`"${before}"`);
        expect(xml).not.toContain('404 Not Found');
    });

    test('sync-collection lists a delete-then-recreate as a single 200 with no 404 row', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        expect((await putCard(uri, vcard(uid), { 'If-None-Match': '*' })).status).toBe(201);
        const token = syncTokenOf(await (await report(syncBody())).text());

        expect((await deleteCard(uri)).status).toBe(204);
        expect((await putCard(uri, vcard(uid, ['EMAIL:again@example.org']), { 'If-None-Match': '*' })).status).toBe(
            201,
        );

        const xml = await (await report(syncBody(token))).text();
        expect(xml).toContain(cardHref(uri));
        expect(xml).not.toContain('404 Not Found');
    });

    test('a byte-identical re-PUT moves no sync token and answers the same ETag', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        const created = await putCard(uri, vcard(uid), { 'If-None-Match': '*' });
        expect(created.status).toBe(201);
        const token = syncTokenOf(await (await report(syncBody())).text());

        const again = await putCard(uri, vcard(uid), { 'If-Match': present(created.headers.get('ETag'), 'the etag') });

        expect(again.status).toBe(204);
        expect(again.headers.get('ETag')).toBe(created.headers.get('ETag'));
        const xml = await (await report(syncBody(token))).text();
        expect(syncTokenOf(xml)).toBe(token);
        expect(xml).not.toContain(cardHref(uri));
    });

    test('sync-collection with a stale generation token is 403 valid-sync-token', async () => {
        const res = await report(syncBody('urn:eigen:sync:0-1'));
        expect(res.status).toBe(403);
        expect(await res.text()).toContain('valid-sync-token');
    });

    test('sync-collection with a future ctag token is 403 valid-sync-token', async () => {
        const token = syncTokenOf(await (await report(syncBody())).text());
        const [, gen, ctag] = present(token.match(/^urn:eigen:sync:(\d+)-(\d+)$/), 'a match');
        const future = `urn:eigen:sync:${gen}-${Number(ctag) + 999}`;
        const res = await report(syncBody(future));
        expect(res.status).toBe(403);
        expect(await res.text()).toContain('valid-sync-token');
    });

    test('sync-collection with a malformed token is 403 valid-sync-token', async () => {
        for (const token of ['urn:eigen:sync:abc', 'nonsense']) {
            const res = await report(syncBody(token));
            expect(res.status).toBe(403);
            expect(await res.text()).toContain('valid-sync-token');
        }
    });

    // A card with a caller-chosen FN, so a query can target it precisely amid the book's other accumulated cards.
    const fnCard = (uid: string, fn: string) =>
        `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nFN:${fn}\r\nN:${fn};;;;\r\nEND:VCARD\r\n`;

    const queryBody = (filterInner: string, opts: { limit?: number } = {}) =>
        `<?xml version="1.0" encoding="utf-8"?>\n` +
        `<CARD:addressbook-query xmlns:D="DAV:" xmlns:CARD="urn:ietf:params:xml:ns:carddav">\n` +
        `<D:prop><D:getetag/><CARD:address-data/></D:prop>\n` +
        `<CARD:filter test="anyof">${filterInner}</CARD:filter>\n` +
        `${opts.limit !== undefined ? `<CARD:limit><CARD:nresults>${opts.limit}</CARD:nresults></CARD:limit>\n` : ''}` +
        `</CARD:addressbook-query>`;

    const fnFilter = (value: string, collation = 'i;unicode-casemap') =>
        `<CARD:prop-filter name="FN"><CARD:text-match collation="${collation}" match-type="contains">${value}</CARD:text-match></CARD:prop-filter>`;

    test('addressbook-query (DAVx5 shape) returns only matching cards with byte-exact address-data', async () => {
        const marker = `Q${crypto.randomUUID().replace(/-/g, '')}`;
        const um = crypto.randomUUID();
        const un = crypto.randomUUID();
        const uriMatch = `${um}.vcf`;
        const uriMiss = `${un}.vcf`;
        const bodyMatch = fnCard(um, `Bob ${marker}`);
        expect((await putCard(uriMatch, bodyMatch, { 'If-None-Match': '*' })).status).toBe(201);
        expect((await putCard(uriMiss, fnCard(un, `Carol ${marker}`), { 'If-None-Match': '*' })).status).toBe(201);

        const res = await report(queryBody(fnFilter('bob')));
        expect(res.status).toBe(207);
        const xml = await res.text();
        expect(xml).toContain(cardHref(uriMatch));
        expect(xml).toContain(bodyMatch); // address-data verbatim (no XML-special chars in the body)
        expect(xml).not.toContain(cardHref(uriMiss));
    });

    test('a query that matches nothing is an empty 207 with no card responses', async () => {
        const res = await report(queryBody(fnFilter(`none-${crypto.randomUUID()}`)));
        expect(res.status).toBe(207);
        const xml = await res.text();
        expect(xml).toContain('multistatus');
        expect(xml).not.toContain('<D:response>');
    });

    test('a query naming an unsupported collation is 403 supported-collation', async () => {
        const res = await report(queryBody(fnFilter('bob', 'x;bogus-collation')));
        expect(res.status).toBe(403);
        expect(await res.text()).toContain('supported-collation');
    });

    test('a filter carrying an unmappable element is 403 supported-filter', async () => {
        const res = await report(queryBody(`<CARD:prop-filter name="FN"/><CARD:not-a-real-filter/>`));
        expect(res.status).toBe(403);
        expect(await res.text()).toContain('supported-filter');
    });

    test('a filter child outside the CardDAV namespace is 403 supported-filter', async () => {
        const res = await report(queryBody(`<D:prop-filter name="FN"/>`));
        expect(res.status).toBe(403);
        expect(await res.text()).toContain('supported-filter');
    });

    test('a pretty-printed REPORT is read trimmed: href, text-match and sync-token', async () => {
        const marker = `P${crypto.randomUUID().replace(/-/g, '')}`;
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        const body = fnCard(uid, `Pretty ${marker}`);
        expect((await putCard(uri, body, { 'If-None-Match': '*' })).status).toBe(201);

        const multiget = await (await report(multigetBody([`\n    ${cardHref(uri)}\n  `]))).text();
        expect(multiget).toContain(body);

        const query = await (await report(queryBody(fnFilter(`\n    ${marker}\n  `)))).text();
        expect(query).toContain(cardHref(uri));

        const token = syncTokenOf(await (await report(syncBody())).text());
        expect((await report(syncBody(`\n    ${token}\n  `))).status).toBe(207);
    });

    test('the limit element caps the number of responses', async () => {
        const marker = `L${crypto.randomUUID().replace(/-/g, '')}`;
        for (let i = 0; i < 3; i++) {
            const uid = crypto.randomUUID();
            expect((await putCard(`${uid}.vcf`, fnCard(uid, `Lim ${marker}`), { 'If-None-Match': '*' })).status).toBe(
                201,
            );
        }
        const xml = await (await report(queryBody(fnFilter(marker), { limit: 2 }))).text();
        expect((xml.match(/<D:response>/g) ?? []).length).toBe(2);
    });

    test('a digit-only text-match value keeps its leading zero (no numeric coercion)', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        const card = `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nFN:Zero Test\r\nN:Zero;;;;\r\nTEL;TYPE=CELL:0612345678\r\nEND:VCARD\r\n`;
        expect((await putCard(uri, card, { 'If-None-Match': '*' })).status).toBe(201);

        // Read as the number 612, the value would never match the phone. A character reference is the same digit.
        for (const value of ['0612', '&#48;612']) {
            const telFilter = `<CARD:prop-filter name="TEL"><CARD:text-match match-type="starts-with">${value}</CARD:text-match></CARD:prop-filter>`;
            const xml = await (await report(queryBody(telFilter))).text();
            expect(xml).toContain(cardHref(uri));
        }
    });

    test('a REPORT that is not well-formed or binds no prefix is 400', async () => {
        for (const body of [
            `<CARD:addressbook-multiget xmlns:D="DAV:" xmlns:CARD="urn:ietf:params:xml:ns:carddav"><D:href>${cardHref('x.vcf')}</D:href>`,
            `<CARD:addressbook-multiget xmlns:D="DAV:"><D:href>${cardHref('x.vcf')}</D:href></CARD:addressbook-multiget>`,
        ]) {
            expect((await report(body)).status).toBe(400);
        }
    });

    test('an addressbook-query with no filter element is 400', async () => {
        const body =
            `<?xml version="1.0" encoding="utf-8"?>\n` +
            `<CARD:addressbook-query xmlns:D="DAV:" xmlns:CARD="urn:ietf:params:xml:ns:carddav">\n` +
            `<D:prop><D:getetag/></D:prop>\n` +
            `</CARD:addressbook-query>`;
        expect((await report(body)).status).toBe(400);
    });

    // --- Partial address-data retrieval (RFC 6352 § 10.4.2): <CARD:address-data> carrying a <CARD:prop
    // name="…"/> subset projects each returned card down to those properties plus the mandatory skeleton
    // (BEGIN/END/VERSION/UID/FN/N); a kept grouped property keeps its same-group X- label. No prop children
    // means full bytes. ---

    // A card with a grouped item1.EMAIL + its item1.X-ABLabel, plus TEL/NOTE/X-SOCIALPROFILE a subset drops.
    // Values carry no XML-special chars, so their lines appear verbatim in the escaped address-data.
    const partialExtra = [
        'item1.EMAIL;TYPE=INTERNET:grace@example.org',
        'item1.X-ABLabel:Work',
        'TEL;TYPE=CELL:+31 6 12345678',
        'NOTE:met at the summit',
        'X-SOCIALPROFILE;type=twitter:https://twitter.com/example',
    ];

    const propChildren = (propNames: string[]) => propNames.map((n) => `<CARD:prop name="${n}"/>`).join('');

    const partialMultigetBody = (hrefs: string[], propNames: string[]) =>
        `<?xml version="1.0" encoding="utf-8"?>\n` +
        `<CARD:addressbook-multiget xmlns:D="DAV:" xmlns:CARD="urn:ietf:params:xml:ns:carddav">\n` +
        `<D:prop><D:getetag/><CARD:address-data>${propChildren(propNames)}</CARD:address-data></D:prop>\n` +
        `${hrefs.map((h) => `<D:href>${h}</D:href>`).join('\n')}\n` +
        `</CARD:addressbook-multiget>`;

    const partialQueryBody = (filterInner: string, propNames: string[]) =>
        `<?xml version="1.0" encoding="utf-8"?>\n` +
        `<CARD:addressbook-query xmlns:D="DAV:" xmlns:CARD="urn:ietf:params:xml:ns:carddav">\n` +
        `<D:prop><D:getetag/><CARD:address-data>${propChildren(propNames)}</CARD:address-data></D:prop>\n` +
        `<CARD:filter test="anyof">${filterInner}</CARD:filter>\n` +
        `</CARD:addressbook-query>`;

    test('addressbook-multiget with a prop subset projects to EMAIL + skeleton and drops the rest', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        expect((await putCard(uri, vcard(uid, partialExtra), { 'If-None-Match': '*' })).status).toBe(201);

        const xml = await (await report(partialMultigetBody([cardHref(uri)], ['EMAIL']))).text();
        // The requested property and its grouped label, byte-identical.
        expect(xml).toContain('item1.EMAIL;TYPE=INTERNET:grace@example.org');
        expect(xml).toContain('item1.X-ABLabel:Work');
        // The mandatory skeleton.
        expect(xml).toContain('BEGIN:VCARD');
        expect(xml).toContain('VERSION:3.0');
        expect(xml).toContain(`UID:${uid}`);
        expect(xml).toContain('N:Doe;John;;;');
        expect(xml).toContain('FN:John Doe');
        // The unrequested properties are gone.
        expect(xml).not.toContain('TEL;TYPE=CELL');
        expect(xml).not.toContain('met at the summit');
        expect(xml).not.toContain('X-SOCIALPROFILE');
    });

    test('addressbook-multiget with an empty address-data (no prop children) returns the full bytes', async () => {
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        const body = vcard(uid, partialExtra);
        expect((await putCard(uri, body, { 'If-None-Match': '*' })).status).toBe(201);

        // multigetBody emits <CARD:address-data/> with no children → full retrieval, byte-identical to the PUT.
        const xml = await (await report(multigetBody([cardHref(uri)]))).text();
        expect(xml).toContain(body);
    });

    test('addressbook-query with a prop subset applies the same projection to matching cards', async () => {
        const marker = `P${crypto.randomUUID().replace(/-/g, '')}`;
        const uid = crypto.randomUUID();
        const uri = `${uid}.vcf`;
        const body =
            `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nFN:Bob ${marker}\r\nN:${marker};Bob;;;\r\n` +
            `item1.EMAIL;TYPE=INTERNET:bob@example.org\r\nitem1.X-ABLabel:Work\r\n` +
            `TEL;TYPE=CELL:+31 6 99999999\r\nNOTE:query note\r\nEND:VCARD\r\n`;
        expect((await putCard(uri, body, { 'If-None-Match': '*' })).status).toBe(201);

        const xml = await (await report(partialQueryBody(fnFilter(marker), ['EMAIL']))).text();
        expect(xml).toContain(cardHref(uri));
        expect(xml).toContain('item1.EMAIL;TYPE=INTERNET:bob@example.org');
        expect(xml).toContain('item1.X-ABLabel:Work');
        expect(xml).toContain(`UID:${uid}`);
        expect(xml).not.toContain('TEL;TYPE=CELL');
        expect(xml).not.toContain('query note');
    });
});
