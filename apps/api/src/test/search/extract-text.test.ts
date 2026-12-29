import { beforeAll, describe, expect, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import * as Y from 'yjs';
import { getHome } from '../../lib/home';
import { collectStickiesText, extractText } from '../../lib/search/extract-text';
import { CONTENT_INDEX_MAX_BYTES } from '../../lib/search/limits';
import type { TestContext } from '../setup';
import { driveGet, driveUpload, firstMountId, getTestContext } from '../setup';

// The main-thread half of search extraction — stickies, chat and plain files are light
// reads. The three collab types extract in the Worker (extract-render.test.ts).

describe('content collectors', () => {
    test('a board is cut to the cap in bytes, inside a long description too', () => {
        const content = {
            columns: [{ title: 'Plans' }],
            tasks: [
                { title: 'Long', description: '漢'.repeat(CONTENT_INDEX_MAX_BYTES) },
                { title: 'Past the cap', description: '' },
            ],
        };
        const text = collectStickiesText(content, CONTENT_INDEX_MAX_BYTES);
        expect(text).toStartWith('Plans Long 漢');
        expect(Buffer.byteLength(text)).toBeLessThanOrEqual(CONTENT_INDEX_MAX_BYTES);
        expect(Buffer.byteLength(text)).toBeGreaterThan(CONTENT_INDEX_MAX_BYTES - 3);
    });
});

describe('extraction dispatch', () => {
    let ctx: TestContext;
    let mountId: string;
    let rootId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        rootId = root.id;
    });

    async function resolve(pathId: string) {
        const home = await getHome(ctx.alice.user.id);
        return home.drive.resolveFile(mountId, pathId);
    }

    // mimeType is caller-controlled on upload, so the container TYPE decides the branch: a plain
    // file claiming an eigen mime has no data.db, and must be skipped rather than handed to a
    // transform that can only ever fail (and leave the row dirty for every later drain).
    test('a plain file wearing an eigen mime is skipped, not sent to the collab loader', async () => {
        const uploaded = await driveUpload<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            rootId,
            new File(['zaphod beeblebrox'], 'spoof-extract.txt', { type: 'application/eigenvector' }),
        );
        expect(uploaded.type).toBe('file');

        const { mount, path } = await resolve(uploaded.id);
        expect(await extractText(mount, path)).toBe('');
    });

    // A title is plain text, and a collaborator can write a field of any type.
    test('a board indexes its columns and cards as they read, without the tags of a description', async () => {
        const { drive, user } = await getHome(ctx.alice.user.id);
        const board = await drive.create(mountId, rootId, 'extract-board', 'stickies', user);
        const { doc } = await drive.getCollabDocument(mountId, board.id);
        doc.transact(() => {
            const add = (root: string, id: string, fields: Record<string, unknown>) =>
                doc.getMap(root).set(id, new Y.Map(Object.entries(fields)));
            add('columns', 'c1', { title: 'In progress' });
            add('tasks', 't1', { title: 'Fix a <b> tag', description: '<p>in <strong>the</strong> parser</p>' });
            add('tasks', 't2', { title: 7, description: 7 });
        });
        await drive.closeCollabDocument(mountId, board.id);

        const { mount, path } = await resolve(board.id);
        expect(await extractText(mount, path)).toBe('In progress Fix a <b> tag in the parser');
    });

    // A .vcf is indexed by the contacts it holds: its raw body is mostly base64 photo, and a folded
    // name is not there to be matched.
    test('a vcard indexes the names, addresses and organisations of its cards', async () => {
        const content =
            'BEGIN:VCARD\r\nVERSION:3.0\r\nN:Beeblebrox;Zaphod;;;\r\nFN:Zaphod Beeblebrox\r\nEMAIL:Zaphod@xn--mnchen-3ya.de\r\nORG:Galactic Government\r\nTITLE:President\r\nEND:VCARD\r\n';
        const uploaded = await driveUpload<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            rootId,
            new File([content], 'crew-extract.vcf', { type: 'text/vcard' }),
        );

        const { mount, path } = await resolve(uploaded.id);
        const text = await extractText(mount, path);
        expect(text).toContain('Zaphod Beeblebrox');
        expect(text).toContain('zaphod@münchen.de');
        expect(text).toContain('Galactic Government');
        expect(text).toContain('President');
    });

    test('a vcard with a very long name is cut to the cap', async () => {
        const uploaded = await driveUpload<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            rootId,
            new File(
                [`BEGIN:VCARD\r\nVERSION:3.0\r\nFN:${'z'.repeat(CONTENT_INDEX_MAX_BYTES * 2)}\r\nEND:VCARD\r\n`],
                'long-name-extract.vcf',
                { type: 'text/vcard' },
            ),
        );

        const { mount, path } = await resolve(uploaded.id);
        expect((await extractText(mount, path)).length).toBe(CONTENT_INDEX_MAX_BYTES);
    });

    test('a plain text file still reads its own bytes', async () => {
        const uploaded = await driveUpload<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            rootId,
            new File(['ford prefect'], 'plain-extract.txt', { type: 'text/plain' }),
        );

        const { mount, path } = await resolve(uploaded.id);
        expect(await extractText(mount, path)).toBe('ford prefect');
    });

    test('a text file cut at the cap drops the character the cut splits, not decodes it as U+FFFD', async () => {
        const head = 'a'.repeat(CONTENT_INDEX_MAX_BYTES - 1);
        const uploaded = await driveUpload<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            rootId,
            new File([`${head}é and more`], 'long-extract.txt', { type: 'text/plain' }),
        );

        const { mount, path } = await resolve(uploaded.id);
        expect(await extractText(mount, path)).toBe(head);
    });
});
