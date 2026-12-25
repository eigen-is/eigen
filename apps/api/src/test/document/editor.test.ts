import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_MIME_DOC } from '@workspace/lib/types/drive';
import type { EditorSaveResult, FileEditorContent } from '@workspace/lib/types/file-kinds';
import type { TextPreviewResult } from '@workspace/lib/types/preview';
import { MAX_INLINE_EDIT_SIZE } from '../../lib/drive/inline-edit';
import { getHome } from '../../lib/home';
import { overwriteFile } from '../mount-test-helpers';
import type { TestContext } from '../setup';
import { assertJson, authedRequest, capUserDrive, driveGet, drivePut, driveUpload, getTestContext } from '../setup';

const BOM = String.fromCharCode(0xfeff);

describe('Editor', () => {
    let ctx: TestContext;
    let mountId: string;
    let rootId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = 'default';
        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        rootId = root.id;
    });

    async function uploadTextFile(name: string, content: string, mimeType = 'text/plain') {
        const file = new File([content], name, { type: mimeType });
        return driveUpload<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, rootId, file);
    }

    async function editorGet(pathId: string): Promise<FileEditorContent> {
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/editor/${ctx.alice.user.id}/${mountId}/${pathId}/content`,
        );
        return assertJson<FileEditorContent>(res);
    }

    async function download(pathId: string): Promise<string> {
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${pathId}/download`,
        );
        return Buffer.from(await res.arrayBuffer()).toString('hex');
    }

    async function editorPut(
        pathId: string,
        body: Record<string, unknown>,
        token = ctx.alice.user.sessionToken,
    ): Promise<{ status: number; data: EditorSaveResult | null }> {
        const res = await authedRequest(token, `/editor/${ctx.alice.user.id}/${mountId}/${pathId}/content`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        // A 413 or a 507 answers a plain-text message, not JSON.
        return { status: res.status, data: await res.json().catch(() => null) };
    }

    describe('GET content', () => {
        // The editor gets the whole text: a .md keeps its frontmatter, a loose file under an Eigen mime opens by name.
        test.each([
            { name: 'notes.md', mimeType: 'text/markdown', content: '---\ntitle: Test\r\n---\n# Hello\r\n\n* one' },
            { name: 'loose.md', mimeType: DRIVE_MIME_DOC, content: '---\ntitle: Loose\n---\n# Body' },
            { name: 'file.json', mimeType: 'application/json', content: '{"key": "value"}' },
            { name: 'file.ts', mimeType: 'text/typescript', content: 'const x: number = 1;' },
            { name: 'file.sh', mimeType: 'text/x-shellscript', content: '#!/bin/bash\necho hello' },
            { name: 'file.txt', mimeType: 'text/plain', content: 'Some notes' },
            { name: 'bom.txt', mimeType: 'text/plain', content: `${BOM}first line\r\nsecond line\r\n` },
        ])('reads $name whole', async ({ name, mimeType, content }) => {
            const uploaded = await uploadTextFile(name, content, mimeType);
            expect((await editorGet(uploaded.id)).content).toBe(content);
        });

        test("a user the file isn't shared with is refused with 403", async () => {
            const uploaded = await uploadTextFile('private.txt', 'private notes');
            const res = await authedRequest(
                ctx.charlie.user.sessionToken,
                `/editor/${ctx.alice.user.id}/${mountId}/${uploaded.id}/content`,
            );
            expect(res.status).toBe(403);
            expect(await res.text()).not.toContain('private notes');
        });

        test('returns 400 for unsupported file types', async () => {
            const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'photo.jpg', { type: 'image/jpeg' });
            const uploaded = await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, rootId, file);
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/editor/${ctx.alice.user.id}/${mountId}/${uploaded.id}/content`,
            );
            expect(res.status).toBe(400);
        });

        test('returns 400 for non-UTF-8 files', async () => {
            const buf = new Uint8Array([0x80, 0x81, 0x82, 0x83]);
            const file = new File([buf], 'binary.txt', { type: 'text/plain' });
            const uploaded = await driveUpload(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, rootId, file);
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/editor/${ctx.alice.user.id}/${mountId}/${uploaded.id}/content`,
            );
            expect(res.status).toBe(400);
        });

        test('a file larger than the inline-edit cap is refused with 413', async () => {
            const uploaded = await uploadTextFile('too-big-to-read.txt', 'x'.repeat(MAX_INLINE_EDIT_SIZE + 1));
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/editor/${ctx.alice.user.id}/${mountId}/${uploaded.id}/content`,
            );
            expect(res.status).toBe(413);
            expect(await res.text()).toBe('File too large to edit');
        });
    });

    describe('PUT content', () => {
        test('saves content when the etag matches, and answers the new one', async () => {
            const uploaded = await uploadTextFile('editable.txt', 'original');
            const initial = await editorGet(uploaded.id);

            const { status, data } = await editorPut(uploaded.id, { content: 'modified', expectedEtag: initial.etag });
            expect(status).toBe(200);
            if (data?.conflict !== false) throw new Error('expected a saved result');

            const reloaded = await editorGet(uploaded.id);
            expect(reloaded.content).toBe('modified');
            expect(data.etag).toBe(reloaded.etag);
        });

        // View mode reads the preview right after the save, and keeps what it answers.
        test('the text preview after a save shows the saved text', async () => {
            const uploaded = await uploadTextFile('previewed.txt', 'original');
            // updatedAt has whole seconds and names the cached preview, so the upload is dated before the save's second.
            const { mount } = await (await getHome(ctx.alice.user.id)).drive.resolveFile(mountId, uploaded.id);
            await mount.updatePath(uploaded.id, { updatedAt: new Date(1000) });
            const url = `/drive/${ctx.alice.user.id}/${mountId}/file/${uploaded.id}/text-preview`;
            const before = await authedRequest(ctx.alice.user.sessionToken, url);
            expect((await assertJson<TextPreviewResult>(before)).body).toContain('original');

            const { etag } = await editorGet(uploaded.id);
            const { data } = await editorPut(uploaded.id, { content: 'modified', expectedEtag: etag });
            expect(data?.conflict).toBe(false);

            const after = await authedRequest(ctx.alice.user.sessionToken, url);
            expect((await assertJson<TextPreviewResult>(after)).body).toContain('modified');
            expect(after.headers.get('cache-control')).not.toBe('no-store');
        });

        test('of two saves from one etag within one second, the second is a conflict', async () => {
            const uploaded = await uploadTextFile('conflict.txt', 'original');
            const initial = await editorGet(uploaded.id);

            const { data: saved } = await editorPut(uploaded.id, { content: 'version2', expectedEtag: initial.etag });
            expect(saved?.conflict).toBe(false);
            const { data } = await editorPut(uploaded.id, { content: 'version3', expectedEtag: initial.etag });

            if (data?.conflict !== true) throw new Error('expected a conflict');
            const reloaded = await editorGet(uploaded.id);
            expect(reloaded.content).toBe('version2');
            expect(data.currentEtag).toBe(reloaded.etag);
        });

        test('a save without an etag is a conflict', async () => {
            const uploaded = await uploadTextFile('no-etag.txt', 'original');

            const { status, data } = await editorPut(uploaded.id, { content: 'unguarded' });
            expect(status).toBe(200);
            expect(data?.conflict).toBe(true);
            expect((await editorGet(uploaded.id)).content).toBe('original');
        });

        // expectedEtag is one etag, not an If-Match value, so `*` doesn't act as force, nor a list with
        // the file's etag in it.
        test.each([
            ['*', () => '*'],
            ['a list', (etag: string) => `"stale", ${etag}`],
        ])('a save with expectedEtag %s is refused', async (_, ifMatchValue) => {
            const uploaded = await uploadTextFile('wildcard-etag.txt', 'original');
            const initial = await editorGet(uploaded.id);

            const expectedEtag = ifMatchValue(initial.etag);
            const { status } = await editorPut(uploaded.id, { content: 'unguarded', expectedEtag });
            expect(status).toBe(422);
            expect((await editorGet(uploaded.id)).content).toBe('original');
        });

        test('a save that sends the frontmatter apart, as a 0.5.2 tab does, is refused', async () => {
            const original = '---\ntitle: Kept\n---\n# Body';
            const uploaded = await uploadTextFile('old-tab.md', original, 'text/markdown');
            const initial = await editorGet(uploaded.id);

            const { status } = await editorPut(uploaded.id, {
                content: '# Changed',
                frontmatter: 'title: Kept',
                expectedEtag: initial.etag,
            });
            expect(status).toBe(422);
            expect((await editorGet(uploaded.id)).content).toBe(original);
        });

        // Another writer, such as a WebDAV PUT without If-Match, lands after the save lets go of the
        // file's lock and before it answers. The save still answers its own etag, so its next save is a
        // conflict and doesn't overwrite the other change.
        test("a save answers its own write's etag, not that of a write landing right after it", async () => {
            const uploaded = await uploadTextFile('own-etag.txt', 'original');
            const initial = await editorGet(uploaded.id);
            const { mount } = await (await getHome(ctx.alice.user.id)).drive.resolveFile(mountId, uploaded.id);
            const writeFileFromTemp = mount.writeFileFromTemp.bind(mount);
            const write = spyOn(mount, 'writeFileFromTemp').mockImplementationOnce(async (...args) => {
                const committed = await writeFileFromTemp(...args);
                await overwriteFile(mount, uploaded.id, Buffer.from('theirs'));
                return committed;
            });
            let saved: Awaited<ReturnType<typeof editorPut>>;
            try {
                saved = await editorPut(uploaded.id, { content: 'mine', expectedEtag: initial.etag });
            } finally {
                write.mockRestore();
            }
            if (saved.data?.conflict !== false) throw new Error('expected a saved result');

            const { data: next } = await editorPut(uploaded.id, {
                content: 'mine again',
                expectedEtag: saved.data.etag,
            });
            expect(next?.conflict).toBe(true);
            expect((await editorGet(uploaded.id)).content).toBe('theirs');
        });

        test('of two saves from one etag, the one that writes second is a conflict', async () => {
            const uploaded = await uploadTextFile('race.txt', 'original');
            const initial = await editorGet(uploaded.id);

            // Hold the file's lock until both saves have passed every check before it and wait on it.
            const { mount } = await (await getHome(ctx.alice.user.id)).drive.resolveFile(mountId, uploaded.id);
            const hold = Promise.withResolvers<void>();
            const held = mount.withPathLock(uploaded.id, () => hold.promise);
            const bothWaiting = Promise.withResolvers<void>();
            let waiting = 0;
            const withPathLock = mount.withPathLock.bind(mount);
            const lock = spyOn(mount, 'withPathLock').mockImplementation(<T>(pathId: string, fn: () => Promise<T>) => {
                if (pathId === uploaded.id && ++waiting === 2) bothWaiting.resolve();
                return withPathLock(pathId, fn);
            });
            let results: Awaited<ReturnType<typeof editorPut>>[];
            try {
                const saves = Promise.all(
                    ['first', 'second'].map((content) =>
                        editorPut(uploaded.id, { content, expectedEtag: initial.etag }),
                    ),
                );
                await bothWaiting.promise;
                hold.resolve();
                await held;
                results = await saves;
            } finally {
                hold.resolve();
                lock.mockRestore();
            }

            expect(results.map((r) => r.status)).toEqual([200, 200]);
            const saved = results.filter((r) => r.data?.conflict === false);
            const conflicts = results.filter((r) => r.data?.conflict === true);
            expect(saved).toHaveLength(1);
            expect(conflicts).toHaveLength(1);

            const reloaded = await editorGet(uploaded.id);
            expect(reloaded.content).toBe(results.indexOf(saved[0]) === 0 ? 'first' : 'second');
            if (conflicts[0].data?.conflict !== true) throw new Error('expected a conflict');
            expect(conflicts[0].data.currentEtag).toBe(reloaded.etag);
        });

        test('force save ignores a stale etag', async () => {
            const uploaded = await uploadTextFile('force.txt', 'original');
            const initial = await editorGet(uploaded.id);
            await editorPut(uploaded.id, { content: 'version2', expectedEtag: initial.etag });

            const { data } = await editorPut(uploaded.id, {
                content: 'forced',
                expectedEtag: initial.etag,
                force: true,
            });
            expect(data?.conflict).toBe(false);

            const reloaded = await editorGet(uploaded.id);
            expect(reloaded.content).toBe('forced');
        });

        // Frontmatter, a byte order mark and CRLF line endings are the file's own, so a save keeps them.
        test.each([
            {
                name: 'fm-save.md',
                mimeType: 'text/markdown',
                content: '---\r\ntitle: Changed\r\n---\r\n* one\r\n+ two\r\n\n\n',
            },
            { name: 'bom-save.txt', mimeType: 'text/plain', content: `${BOM}first line\r\nsecond line\r\n` },
        ])('a save of $name writes its content byte for byte', async ({ name, mimeType, content }) => {
            const uploaded = await uploadTextFile(name, 'seed', mimeType);
            const initial = await editorGet(uploaded.id);

            const { data } = await editorPut(uploaded.id, { content, expectedEtag: initial.etag });
            expect(data?.conflict).toBe(false);
            expect(await download(uploaded.id)).toBe(Buffer.from(content).toString('hex'));
        });

        test('rejects a save larger than the inline-edit cap with 413', async () => {
            const uploaded = await uploadTextFile('too-big.txt', 'seed');
            const initial = await editorGet(uploaded.id);
            const { status } = await editorPut(uploaded.id, {
                content: 'x'.repeat(MAX_INLINE_EDIT_SIZE + 1),
                expectedEtag: initial.etag,
            });
            expect(status).toBe(413);
        });

        // A user's drive meets the larger of its own cap and the server default, so this lowers both to
        // leave room for the seed but not for a 4 MB save.
        async function withFullMount(run: () => Promise<void>): Promise<void> {
            const home = await getHome(ctx.alice.user.id);
            const usedMB = home.drive.size(mountId) / (1024 * 1024);
            const restore = await capUserDrive(ctx.alice.user.id, mountId, usedMB + 1);
            try {
                await run();
            } finally {
                await restore();
            }
        }
        const tooBig = 'y'.repeat(4 * 1024 * 1024);

        test('rejects a save that would exceed the mount quota with 507', async () => {
            const editable = await uploadTextFile('quota-edit.txt', 'seed');
            const initial = await editorGet(editable.id);
            await withFullMount(async () => {
                const { status } = await editorPut(editable.id, { content: tooBig, expectedEtag: initial.etag });
                expect(status).toBe(507);
            });
        });

        test("a reader's save on a full mount is refused with 403", async () => {
            const shared = await uploadTextFile('quota-reader.txt', 'seed');
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${shared.id}/acl`, {
                add: [{ id: ctx.bob.user.email, read: true, write: false }],
            });
            const initial = await editorGet(shared.id);
            await withFullMount(async () => {
                const { status } = await editorPut(
                    shared.id,
                    { content: tooBig, expectedEtag: initial.etag },
                    ctx.bob.user.sessionToken,
                );
                expect(status).toBe(403);
            });
        });

        test('a stale save on a full mount is a conflict', async () => {
            const editable = await uploadTextFile('quota-stale.txt', 'seed');
            const initial = await editorGet(editable.id);
            await editorPut(editable.id, { content: 'changed', expectedEtag: initial.etag });
            await withFullMount(async () => {
                const { status, data } = await editorPut(editable.id, { content: tooBig, expectedEtag: initial.etag });
                expect(status).toBe(200);
                expect(data?.conflict).toBe(true);
            });
        });
    });
});
