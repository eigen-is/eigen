import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { encodeSheetsSnapshot } from '@workspace/lib/sheets';
import type { SearchResponse } from '@workspace/lib/types/search';
import { sql } from 'drizzle-orm';
import * as Y from 'yjs';
import { ApiError } from '../../lib/core/errors';
import { documentTransformRunner } from '../../lib/document/transform/runner';
import { flushContentReindex, overwriteFile } from '../mount-test-helpers';
import {
    assertJson,
    authedRequest,
    chatPost,
    createTestGuest,
    createTestUser,
    driveDelete,
    driveGet,
    drivePost,
    drivePut,
    driveUpload,
    getTestContext,
} from '../setup';

describe('Drive content-index', () => {
    let ctx: Awaited<ReturnType<typeof getTestContext>>;
    let mountId: string;
    let rootId: string;
    let home: Awaited<ReturnType<typeof import('../../lib/home').getHome>>;

    beforeAll(async () => {
        ctx = await getTestContext();
        const { data: mounts } = await ctx.alice.api.drive({ ownerId: ctx.alice.user.id }).mounts.get();
        mountId = mounts![0].id;
        const root = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        rootId = root.id;
        const { getHome } = await import('../../lib/home');
        home = await getHome(ctx.alice.user.id);
    });

    // Hits the real /search endpoint with ?sources=file so results come through
    // the same FTS + path_content pipeline that production uses.
    async function searchFile(term: string): Promise<SearchResponse> {
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/search/${ctx.alice.user.id}?sources=file&q=${term}`,
        );
        return assertJson<SearchResponse>(res);
    }

    test('a sheet body becomes searchable after a reindex sweep, and honours the 2-min cap', async () => {
        const sheetsPath = await home.drive.create(mountId, rootId, 'reindex-sheet', 'sheets', home.user);
        const collab = await home.drive.getCollabDocument(mountId, sheetsPath.id);
        const sheets = [
            {
                id: 'sheet-1',
                name: 'Sheet1',
                order: 0,
                config: {},
                celldata: [{ r: 0, c: 0, v: { m: 'zarquon', v: 'zarquon' } }],
            },
        ];
        collab.doc.transact(() => {
            collab.doc.getMap('state').set('snapshot', encodeSheetsSnapshot(sheets, { computed: false }));
        });

        // Fire onSync → marks the container contentDirty.
        await home.drive.flushContainerDb(mountId, sheetsPath.id);
        // Drain the dirty bit off the request path.
        await flushContentReindex(home.drive);

        expect(home.drive.search({ q: 'zarquon', limit: 20 }).some((h) => h.id === sheetsPath.id)).toBe(true);

        // Second immediate reindex is a no-op (within the 2-min cap) — content stays indexed.
        await flushContentReindex(home.drive);
        expect(home.drive.search({ q: 'zarquon', limit: 20 }).some((h) => h.id === sheetsPath.id)).toBe(true);
    });

    test('DOC body is searchable', async () => {
        const docPath = await home.drive.create(mountId, rootId, 'rt-doc', 'doc', home.user);
        const collab = await home.drive.getCollabDocument(mountId, docPath.id);
        const p = new Y.XmlElement('paragraph');
        p.insert(0, [new Y.XmlText('flibberdoc content here')]);
        collab.doc.getXmlFragment('default').insert(0, [p]);
        await home.drive.flushContainerDb(mountId, docPath.id);
        await flushContentReindex(home.drive);
        expect((await searchFile('flibberdoc')).file.some((h) => h.id === docPath.id)).toBe(true);
    });

    // copyPath byte-copies the container's data.db (no onSync fires for the new container),
    // so the copy must be marked contentDirty by copyPath itself or its body never indexes.
    test('a COPIED doc body is searchable (copy marks the new container dirty)', async () => {
        const src = await home.drive.create(mountId, rootId, 'rt-copysrc', 'doc', home.user);
        const collab = await home.drive.getCollabDocument(mountId, src.id);
        const p = new Y.XmlElement('paragraph');
        p.insert(0, [new Y.XmlText('flibbercopy content here')]);
        collab.doc.getXmlFragment('default').insert(0, [p]);
        await home.drive.flushContainerDb(mountId, src.id);
        await flushContentReindex(home.drive);

        // The search term lives only in the body (neither name contains it), so a hit on the
        // copy proves the copied container's body was indexed.
        const copied = await home.drive.copyPath(
            mountId,
            src.id,
            { drive: home.drive, mountId, parentId: rootId },
            'rt-copydst',
            home.user,
        );
        await flushContentReindex(home.drive);
        expect((await searchFile('flibbercopy')).file.some((h) => h.id === copied.id)).toBe(true);
    });

    test('SLIDES body is searchable', async () => {
        const slidesPath = await home.drive.create(mountId, rootId, 'rt-slides', 'slides', home.user);
        const collab = await home.drive.getCollabDocument(mountId, slidesPath.id);
        // A deck is a canvas: one frame, one rich-text element homed to it.
        collab.doc.transact(() => {
            const frame = new Y.Map();
            frame.set('id', 'f1');
            frame.set('index', 'a0');
            frame.set('name', 'Slide 1');
            frame.set('background', '');
            collab.doc.getMap('frames').set('f1', frame);
            const el = new Y.Map();
            el.set('id', 'el1');
            el.set('type', 'rectangle');
            el.set('autoFit', true);
            el.set('index', 'a0');
            el.set('frameId', 'f1');
            el.set('html', '<p>flibberslide deck</p>');
            collab.doc.getMap('elements').set('el1', el);
        });
        await home.drive.flushContainerDb(mountId, slidesPath.id);
        await flushContentReindex(home.drive);
        expect((await searchFile('flibberslide')).file.some((h) => h.id === slidesPath.id)).toBe(true);
    });

    test('STICKIES card title + description are searchable', async () => {
        const stk = await home.drive.create(mountId, rootId, 'rt-stickies', 'stickies', home.user);
        const collab = await home.drive.getCollabDocument(mountId, stk.id);
        collab.doc.transact(() => {
            const tasks = collab.doc.getMap('tasks');
            const card = new Y.Map();
            card.set('id', 't1');
            card.set('title', 'flibbercard');
            card.set('description', 'with flibberdesc inside');
            tasks.set('t1', card);
            const columns = collab.doc.getMap('columns');
            const col = new Y.Map();
            col.set('id', 'c1');
            col.set('title', 'Backlog');
            columns.set('c1', col);
        });
        await home.drive.flushContainerDb(mountId, stk.id);
        await flushContentReindex(home.drive);
        expect((await searchFile('flibbercard')).file.some((h) => h.id === stk.id)).toBe(true);
        expect((await searchFile('flibberdesc')).file.some((h) => h.id === stk.id)).toBe(true);
    });

    test("a peer's scalar entry does not keep a STICKIES board out of search", async () => {
        const stk = await home.drive.create(mountId, rootId, 'rt-stickies-scalar', 'stickies', home.user);
        const collab = await home.drive.getCollabDocument(mountId, stk.id);
        collab.doc.transact(() => {
            const tasks = collab.doc.getMap('tasks');
            const card = new Y.Map();
            card.set('title', 'wobblecard');
            tasks.set('t1', card);
            tasks.set('t2', 'not-a-card');
            collab.doc.getMap('columns').set('c1', 7);
        });
        await home.drive.flushContainerDb(mountId, stk.id);
        await flushContentReindex(home.drive);
        expect((await searchFile('wobblecard')).file.some((h) => h.id === stk.id)).toBe(true);
    });

    // chatPost writes the chat's data.db inside withDatabase, and the database stays open for the
    // idle window after it. So flushContainerDb finds it open and flushes it, and its onSync marks the
    // chat for the reindex. The test and the in-process routes share one Home and Mount.
    test('CHAT recent messages are searchable', async () => {
        const chat = await drivePost(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${rootId}/create/chat`,
            { fileName: 'rt-chat' },
        );
        await chatPost(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `${chat.id}/messages`, {
            content: 'flibberchat message body',
        });
        // flush triggers onSync → markContainerContentDirty on the chat container.
        await home.drive.flushContainerDb(mountId, chat.id);
        await flushContentReindex(home.drive);
        expect((await searchFile('flibberchat')).file.some((h) => h.id === chat.id)).toBe(true);
    });

    test('a CHAT emote is searchable by the sentence a bystander reads, not its stored key, and a whisper not at all', async () => {
        const chat = await drivePost(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${rootId}/create/chat`,
            { fileName: 'emote-chat' },
        );
        const guest = await createTestGuest('Emote Reader');
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${chat.id}/acl`, {
            add: [{ id: guest.email, read: true, write: true }],
        });
        const post = (content: string) =>
            chatPost(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `${chat.id}/messages`, { content });
        await post(`/mindblown <@${guest.email}>`);
        await post(`/whisper <@${guest.email}> hushedquokka`);
        await home.drive.flushContainerDb(mountId, chat.id);
        await flushContentReindex(home.drive);

        expect((await searchFile('temples')).file.some((h) => h.id === chat.id)).toBe(true);
        expect((await searchFile('mindblown')).file.some((h) => h.id === chat.id)).toBe(false);
        expect((await searchFile('hushedquokka')).file.some((h) => h.id === chat.id)).toBe(false);
    });

    test("a CHAT message is searchable by its author's name, and never by a member's address", async () => {
        const ottoline = await createTestUser('ottoline@test.eigen.is', 'testpassword123', 'Ottoline Brackwater');
        const chat = await drivePost(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${rootId}/create/chat`,
            { fileName: 'author-chat' },
        );
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${chat.id}/acl`, {
            add: [{ id: ottoline.email, read: true, write: true }],
        });
        await chatPost(ottoline.sessionToken, ctx.alice.user.id, mountId, `${chat.id}/messages`, {
            content: 'the agenda is attached',
        });
        await home.drive.flushContainerDb(mountId, chat.id);
        await flushContentReindex(home.drive);

        expect((await searchFile('brackwater')).file.some((h) => h.id === chat.id)).toBe(true);
        expect((await searchFile(encodeURIComponent(ottoline.email))).file.some((h) => h.id === chat.id)).toBe(false);
    });

    // Plaintext files get contentDirty = 1 at upload time (write-path mark), so no
    // flushContainerDb is needed — flushContentReindex alone drains the dirty bit.
    test('PLAINTEXT file body is searchable (no flush — write-path mark)', async () => {
        const file = new File([new TextEncoder().encode('flibbertext inside a plaintext file')], 'notes.txt', {
            type: 'text/plain',
        });
        const uploaded = await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, rootId, file);
        await flushContentReindex(home.drive);
        expect((await searchFile('flibbertext')).file.some((h) => h.id === uploaded.id)).toBe(true);
    });

    test('a NAME match outranks a body-only match (end to end)', async () => {
        // File A: unique term only in body; File B: unique term in name only (content is 1 opaque byte).
        const a = new File([new TextEncoder().encode('contains zonktoken in body')], 'plain-a.txt', {
            type: 'text/plain',
        });
        const upA = await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, rootId, a);
        const b = new File([new Uint8Array([1])], 'zonktoken-named.txt', { type: 'text/plain' });
        const upB = await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, rootId, b);
        await flushContentReindex(home.drive);
        const ids = (await searchFile('zonktoken')).file.map((h) => h.id);
        expect(ids).toContain(upA.id);
        expect(ids).toContain(upB.id);
        // name hits are merged before body-only hits, so upB (name match) must precede upA (body match).
        expect(ids.indexOf(upB.id)).toBeLessThan(ids.indexOf(upA.id));
    });

    test('deleting a file removes its body from search', async () => {
        const file = new File([new TextEncoder().encode('ephemeral zappotoken text')], 'gone.txt', {
            type: 'text/plain',
        });
        const up = await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, rootId, file);
        await flushContentReindex(home.drive);
        expect((await searchFile('zappotoken')).file.some((h) => h.id === up.id)).toBe(true);
        // driveDelete trashes the path; search filters on trashedAt IS NULL so it disappears.
        await driveDelete(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${up.id}`);
        expect((await searchFile('zappotoken')).file.some((h) => h.id === up.id)).toBe(false);
    });

    test('the ~100 KB cap drops content past the limit', async () => {
        const needle = 'caplimittoken';
        // needle is appended after 150 KB of padding — well past the 100 KB read cap.
        const big = `${'x'.repeat(150_000)} ${needle}`;
        const file = new File([new TextEncoder().encode(big)], 'big.txt', { type: 'text/plain' });
        const up = await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, rootId, file);
        await flushContentReindex(home.drive);
        expect((await searchFile(needle)).file.some((h) => h.id === up.id)).toBe(false);
    });

    test('container internals never surface as body hits', async () => {
        // A doc whose body contains a term must surface the CONTAINER, never its data.db child.
        const docPath = await home.drive.create(mountId, rootId, 'rt-internal', 'doc', home.user);
        const collab = await home.drive.getCollabDocument(mountId, docPath.id);
        const p = new Y.XmlElement('paragraph');
        p.insert(0, [new Y.XmlText('internalcheck token')]);
        collab.doc.getXmlFragment('default').insert(0, [p]);
        await home.drive.flushContainerDb(mountId, docPath.id);
        await flushContentReindex(home.drive);
        const hits = (await searchFile('internalcheck')).file;
        // The container itself is found by its indexed body content.
        expect(hits.some((h) => h.id === docPath.id)).toBe(true);
        // No hit has the container as its parent — data.db / media / chat internals are excluded.
        expect(hits.every((h) => h.parentId !== docPath.id)).toBe(true);
    });

    // Collab bodies extract inside the transform Worker, so a refused job (503) must fail
    // that drain row: the dirty bit stays set and the previously indexed body survives
    // untouched. There is no main-thread fallback to quietly re-extract it.
    test('a refused Worker extract keeps the sheet dirty and its indexed body unchanged', async () => {
        const sheetsPath = await home.drive.create(mountId, rootId, 'reindex-refused', 'sheets', home.user);
        const collab = await home.drive.getCollabDocument(mountId, sheetsPath.id);
        const writeCell = (text: string) => {
            const sheets = [
                {
                    id: 'sheet-1',
                    name: 'Sheet1',
                    order: 0,
                    config: {},
                    celldata: [{ r: 0, c: 0, v: { m: text, v: text } }],
                },
            ];
            collab.doc.transact(() => {
                collab.doc.getMap('state').set('snapshot', encodeSheetsSnapshot(sheets, { computed: false }));
            });
        };

        writeCell('staleflibber');
        await home.drive.flushContainerDb(mountId, sheetsPath.id);
        await flushContentReindex(home.drive);
        expect((await searchFile('staleflibber')).file.some((h) => h.id === sheetsPath.id)).toBe(true);

        // New body, and the row aged back into the drain window — the 2-min cap would defer it.
        writeCell('freshflibber');
        await home.drive.flushContainerDb(mountId, sheetsPath.id);
        const { mount } = await home.drive.resolveFile(mountId, sheetsPath.id);
        mount.db.run(sql`UPDATE paths SET contentDirty = 1, contentIndexedAt = 0 WHERE id = ${sheetsPath.id}`);

        const runSpy = spyOn(documentTransformRunner, 'run').mockImplementation(() => {
            throw new ApiError(503, 'The server is busy, please try again in a moment');
        });
        const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
        try {
            await flushContentReindex(home.drive);
        } finally {
            errorSpy.mockRestore();
            runSpy.mockRestore();
        }

        const [row] = mount.db.all(sql`SELECT contentDirty FROM paths WHERE id = ${sheetsPath.id}`) as {
            contentDirty: number;
        }[];
        expect(row.contentDirty).toBe(1);
        expect((await searchFile('staleflibber')).file.some((h) => h.id === sheetsPath.id)).toBe(true);
        expect((await searchFile('freshflibber')).file.some((h) => h.id === sheetsPath.id)).toBe(false);
    });

    // A document too big or too slow for the transform process would run out of memory, or time out, again on every
    // drain: it indexes as nothing, as a vCard the decoder refuses does, and leaves the row clean.
    test.each([
        ['out-of-memory', 'Document transform ran out of memory'],
        ['timeout', 'Document transform timed out'],
    ] as const)(
        'an extract that failed with %s indexes the sheet as empty and clears its dirty bit',
        async (code, message) => {
            const sheetsPath = await home.drive.create(mountId, rootId, `reindex-${code}`, 'sheets', home.user);
            const collab = await home.drive.getCollabDocument(mountId, sheetsPath.id);
            const sheets = [
                {
                    id: 'sheet-1',
                    name: 'Sheet1',
                    order: 0,
                    config: {},
                    celldata: [{ r: 0, c: 0, v: { m: 'oomflibber', v: 'oomflibber' } }],
                },
            ];
            collab.doc.transact(() => {
                collab.doc.getMap('state').set('snapshot', encodeSheetsSnapshot(sheets, { computed: false }));
            });
            await home.drive.flushContainerDb(mountId, sheetsPath.id);
            await flushContentReindex(home.drive);
            expect((await searchFile('oomflibber')).file.some((h) => h.id === sheetsPath.id)).toBe(true);

            const { mount } = await home.drive.resolveFile(mountId, sheetsPath.id);
            mount.db.run(sql`UPDATE paths SET contentDirty = 1, contentIndexedAt = 0 WHERE id = ${sheetsPath.id}`);
            const runSpy = spyOn(documentTransformRunner, 'run').mockImplementation(async () => ({
                ok: false as const,
                error: { code, message },
            }));
            try {
                await flushContentReindex(home.drive);
            } finally {
                runSpy.mockRestore();
            }

            const [row] = mount.db.all(sql`SELECT contentDirty FROM paths WHERE id = ${sheetsPath.id}`) as {
                contentDirty: number;
            }[];
            expect(row.contentDirty).toBe(0);
            expect((await searchFile('oomflibber')).file.some((h) => h.id === sheetsPath.id)).toBe(false);
        },
    );

    // The drain captures the document at job start, but queue wait plus the Worker can
    // take minutes. An edit that syncs inside that window must survive the older body's
    // success — clearing the bit there leaves the newer content unindexed until some
    // unrelated future write re-dirties the row.
    test('an edit during an extract keeps the container dirty until it is re-extracted', async () => {
        const sheetsPath = await home.drive.create(mountId, rootId, 'reindex-race', 'sheets', home.user);
        const collab = await home.drive.getCollabDocument(mountId, sheetsPath.id);
        const writeCell = (text: string) => {
            const sheets = [
                {
                    id: 'sheet-1',
                    name: 'Sheet1',
                    order: 0,
                    config: {},
                    celldata: [{ r: 0, c: 0, v: { m: text, v: text } }],
                },
            ];
            collab.doc.transact(() => {
                collab.doc.getMap('state').set('snapshot', encodeSheetsSnapshot(sheets, { computed: false }));
            });
        };

        writeCell('raceoldflibber');
        await home.drive.flushContainerDb(mountId, sheetsPath.id);
        await flushContentReindex(home.drive);

        const { mount } = await home.drive.resolveFile(mountId, sheetsPath.id);
        const dueNow = () => mount.db.run(sql`UPDATE paths SET contentIndexedAt = 0 WHERE id = ${sheetsPath.id}`);
        const contentDirty = () =>
            (
                mount.db.all(sql`SELECT contentDirty FROM paths WHERE id = ${sheetsPath.id}`) as {
                    contentDirty: number;
                }[]
            )[0].contentDirty;

        mount.db.run(sql`UPDATE paths SET contentDirty = 1, contentIndexedAt = 0 WHERE id = ${sheetsPath.id}`);

        // The runner is a process-wide singleton — scope the interception to the extract.
        const real = documentTransformRunner.run.bind(documentTransformRunner);
        const runSpy = spyOn(documentTransformRunner, 'run').mockImplementation(async (request, opts) => {
            if (request.kind !== 'extract-text') return real(request, opts);
            // A newer edit lands and syncs while this extract is in flight.
            writeCell('racenewflibber');
            await home.drive.flushContainerDb(mountId, sheetsPath.id);
            return { ok: true, result: { text: 'racemidflibber' }, warnings: [] };
        });
        try {
            await flushContentReindex(home.drive);
        } finally {
            runSpy.mockRestore();
        }

        // The extracted body landed, but the newer edit's dirty bit is still standing.
        expect((await searchFile('racemidflibber')).file.some((h) => h.id === sheetsPath.id)).toBe(true);
        expect(contentDirty()).toBe(1);

        // The cap window deferred the retry; once due, the newer body indexes and clears.
        dueNow();
        await flushContentReindex(home.drive);
        expect((await searchFile('racenewflibber')).file.some((h) => h.id === sheetsPath.id)).toBe(true);
        expect(contentDirty()).toBe(0);
    });

    // The write path sets the bit, then awaits ancestor invalidation before it kicks
    // the queue. An extract completing inside that await must not clear the bit the
    // newer write just set.
    test('a file write landing while its extract completes keeps the row dirty', async () => {
        const file = new File([new TextEncoder().encode('genracestale body')], 'gen-race.txt', {
            type: 'text/plain',
        });
        const uploaded = await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, rootId, file);
        await flushContentReindex(home.drive);

        const { mount } = await home.drive.resolveFile(mountId, uploaded.id);
        mount.db.run(sql`UPDATE paths SET contentDirty = 1, contentIndexedAt = 0 WHERE id = ${uploaded.id}`);

        // Hold this path's extract open at its storage read.
        const realRead = mount.readRange.bind(mount);
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const readSpy = spyOn(mount, 'readRange').mockImplementation(async (pathId, start, end) => {
            if (pathId !== uploaded.id) return realRead(pathId, start, end);
            readSpy.mockRestore();
            await gate;
            return realRead(pathId, start, end);
        });
        const drainP = mount.reindexQueue!.drain();

        // The write lands mid-extract, and the extract completes INSIDE the write's
        // ancestor-invalidation await — after the bit was set, before the write returns.
        const realInvalidate = mount.invalidateAncestorsOf.bind(mount);
        const invalidateSpy = spyOn(mount, 'invalidateAncestorsOf').mockImplementation(async (pathId) => {
            invalidateSpy.mockRestore();
            await realInvalidate(pathId);
            release();
            await drainP;
        });
        try {
            await overwriteFile(mount, uploaded.id, Buffer.from('genracefresh body'));
        } finally {
            invalidateSpy.mockRestore();
            readSpy.mockRestore();
        }

        const [row] = mount.db.all(sql`SELECT contentDirty FROM paths WHERE id = ${uploaded.id}`) as {
            contentDirty: number;
        }[];
        expect(row.contentDirty).toBe(1);
    });
});
