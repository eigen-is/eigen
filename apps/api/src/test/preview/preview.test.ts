import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import * as nodeFs from 'node:fs';
import { promises as fsPromises, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeCardToDoc } from '@workspace/lib/collab/yjs-utils';
import { ICS_MAX_BYTES } from '@workspace/lib/constants/calendar';
import { VCARD_MAX_BYTES } from '@workspace/lib/constants/contact';
import { EML_MAX_BYTES } from '@workspace/lib/constants/mail';
import { TEXT_PREVIEW_MAX_BYTES } from '@workspace/lib/constants/preview';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_MIME_SLIDES } from '@workspace/lib/types/drive';
import { EML_MIME, ICS_MIME } from '@workspace/lib/types/file-kinds';
import sharp from 'sharp';
import * as Y from 'yjs';
import type {
    CollabPreviewJob,
    DocumentTransformResponse,
    TransformError,
} from '../../lib/document/transform/protocol';
import type { TransformPriority } from '../../lib/document/transform/runner';
import { BUSY_MESSAGE, documentTransformRunner } from '../../lib/document/transform/runner';
import { SharedDrive } from '../../lib/drive/shared-drive';
import { getHome } from '../../lib/home/get-home';
import { Mount } from '../../lib/mount/mount';
import { isExiftoolCandidate } from '../../lib/preview/exiftool-preview';
import { renderMarkdownPreviewBody } from '../../lib/preview/markdown-render';
import {
    COLLAB_STATE_FORMAT,
    EML_FORMAT,
    getScreenPreview,
    getTextPreview,
    getVCardPreview,
    ICS_FORMAT,
    TEXT_FORMAT,
    VCARD_FORMAT,
} from '../../lib/preview/preview-cache';
import { isVideoCandidate } from '../../lib/preview/video-preview';
import { generateImagePreview, saveThumbnail } from '../../lib/shared/thumbnails';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { createGetLocalDatabase } from '../fault-storage-helpers';
import {
    buildGoldenVectorScene,
    GOLDEN_MEDIA_NAME,
    seedDocumentMedia,
    seedVectorDoc,
} from '../fixtures/golden-documents';
import { createTestMountConfig, overwriteFile, seedFile } from '../mount-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import {
    app,
    authedRequest,
    createTestGuest,
    driveGet,
    drivePost,
    driveUpload,
    getTestContext,
    TEST_PNG_BYTES,
} from '../setup';
import { runSlow } from '../test-env';
import { eventually, present } from '../wait-test-helpers';

// The cache's own tests read as a member's request: a miss runs in the foreground.
const foreground = async (): Promise<TransformPriority> => 'foreground';

const CANCELED: DocumentTransformResponse = { ok: false, error: { code: 'canceled', message: 'Request was canceled' } };

describe('Preview', () => {
    let token: string;
    let ownerId: string;
    const mountId = 'default';
    let rootId: string;

    beforeAll(async () => {
        const ctx = await getTestContext();
        token = ctx.alice.user.sessionToken;
        ownerId = ctx.alice.user.id;
        const root = await driveGet(token, ownerId, mountId, 'root');
        rootId = root.id;
    });

    async function uploadAndTextPreview(name: string, content: string, mimeType: string) {
        const file = new File([content], name, { type: mimeType });
        const uploaded = await driveUpload(token, ownerId, mountId, rootId, file);
        const res = await authedRequest(token, `/drive/${ownerId}/${mountId}/file/${uploaded.id}/text-preview`);
        return { res, uploaded };
    }

    // A thumbnail is made in the background after the upload answers, so the stored row is polled for it.
    async function thumbnailed(pathId: string, timeoutMs?: number): Promise<DrivePath> {
        const drive = (await getHome(ownerId)).drive;
        return eventually(
            async () => {
                const { path } = await drive.resolveFile(mountId, pathId);
                return path.thumbnail ? path : undefined;
            },
            `the thumbnail of ${pathId}`,
            timeoutMs,
        );
    }

    test('text file returns json body preview', async () => {
        const { res } = await uploadAndTextPreview('test.txt', 'Hello world', 'text/plain');
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.body).toContain('Hello world');
        expect(data.mode).toBe('plaintext');
    });

    // It answers under its own route instead — a raw body is mostly base64 photo.
    test('a vcard has no text preview — it answers under its own route instead', async () => {
        const content = 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Jane Doe\r\nEND:VCARD\r\n';
        const { res } = await uploadAndTextPreview('no-text.vcf', content, 'text/vcard');
        expect(res.status).toBe(404);
    });

    test('plaintext preview renders prose paragraphs, not a code block', async () => {
        const content = 'First line\nsecond line\n\nSecond paragraph with <b>markup</b>';
        const { res } = await uploadAndTextPreview('para.txt', content, 'text/plain');
        expect(res.status).toBe(200);
        const data = await res.json();
        // eigen-prose paints every <pre> as a dark non-wrapping code block — .txt must read
        // like rendered markdown instead: paragraphs on blank lines, <br> on single newlines.
        expect(data.body).not.toContain('<pre>');
        expect(data.body).toContain('<p>First line<br>second line</p>');
        expect(data.body).toContain('<p>Second paragraph with &lt;b&gt;markup&lt;/b&gt;</p>');
    });

    test('markdown file returns rendered body', async () => {
        const { res } = await uploadAndTextPreview('test.md', '# Title\n\nSome **bold** text', 'text/markdown');
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.body).toContain('<h1>Title</h1>');
        expect(data.body).toContain('<strong>bold</strong>');
        expect(data.mode).toBe('markdown');
    });

    test('markdown frontmatter renders as an escaped code block instead of a heading', async () => {
        const content =
            '---\r\ntitle: Test <b>raw</b>\r\ntags: [a, b]\r\n---\r\nSome text\r\n\r\n---\r\n\r\nAfter rule';
        const { res } = await uploadAndTextPreview('frontmatter.md', content, 'text/markdown');
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.body).toContain('<pre><code>title: Test &lt;b&gt;raw&lt;/b&gt;\ntags: [a, b]</code></pre>');
        expect(data.body).toContain('<p>Some text</p>');
        expect(data.body).toContain('<hr>');
        expect(data.body).toContain('<p>After rule</p>');
        expect(data.mode).toBe('markdown');
    });

    test.each([
        ['a later pair of rules', 'Intro\n\n---\nkey: value\n---\n\nEnd'],
        ['a rule on the first line', '---\n\nIntro\n\n---\n\nEnd'],
        ['a rule right above text', '---\nIntro\n\n---\n\nEnd'],
        ['a rule right above a heading', '---\n# Step: one\n\n---\n\nEnd'],
        ['a rule right above a list', '---\n- Milk: two\n\n---\n\nEnd'],
        ['a rule right above bold text', '---\n**Date**: today\n\n---\n\nEnd'],
        ['a rule right above a link', '---\nhttps://eigen.is\n\n---\n\nEnd'],
        ['a block that never closes', '---\ntitle: Test\n\nEnd'],
    ])('markdown with %s has no frontmatter block', (_case, content) => {
        const body = renderMarkdownPreviewBody(content);
        expect(body).toContain('<hr>');
        expect(body).toContain('<p>End</p>');
        expect(body).not.toContain('<pre>');
    });

    test.each([
        ['a key with a space', 'Date created: 2026'],
        ['a key in another script', '日付: 2026'],
        ['a list under its first key', 'tags:\n  - a'],
    ])('markdown frontmatter with %s and nothing after it is a block', (_case, yaml) => {
        const body = renderMarkdownPreviewBody(`--- \n${yaml}\n--- `);
        expect(body.trim()).toBe(`<pre><code>${yaml}</code></pre>`);
    });

    test('a byte order mark does not hide what a markdown file starts with', () => {
        expect(renderMarkdownPreviewBody('\uFEFF# Title')).toContain('<h1>Title</h1>');
        const body = renderMarkdownPreviewBody('\uFEFF---\r\ntitle: Test\r\n---\r\nText');
        expect(body).toContain('<pre><code>title: Test</code></pre>');
    });

    // DOMPurify answers a parse that ran out of memory with nothing, which would show the file as empty.
    test('markdown whose parse fails is an error, not an empty page', () => {
        // Past its wrapper, the one parser every jsdom window calls.
        const { implementation } = require('jsdom/lib/jsdom/living/domparsing/DOMParser-impl.js');
        const parse = spyOn(implementation.prototype, 'parseFromString').mockImplementation(() => {
            throw new RangeError('Out of memory');
        });
        try {
            expect(() => renderMarkdownPreviewBody('# Title')).toThrow('could not be parsed');
        } finally {
            parse.mockRestore();
        }
    });

    test('markdown remote image cannot beacon a viewer', async () => {
        // The body renders as live DOM in the drive hero, so a `.md` image pointing at a
        // remote URL must not survive into an <img src> that fetches on every view.
        const content = 'Look here: ![x](http://evil.example/beacon)\n\nreadable text';
        const { res } = await uploadAndTextPreview('beacon.md', content, 'text/markdown');
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.body).toContain('readable text');
        expect(data.body).not.toContain('http://evil.example');
    });

    test('code file returns syntax highlighted body', async () => {
        const { res } = await uploadAndTextPreview('test.json', '{"key": "value"}', 'application/json');
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.body).toContain('hljs-attr');
        expect(data.mode).toBe('code');
    });

    test.each([
        { name: 'empty.md', mimeType: 'text/markdown', content: '', body: '<p></p>' },
        { name: 'link-reference.md', mimeType: 'text/markdown', content: '[x]: http://a.b', body: '<p></p>' },
        { name: 'empty.txt', mimeType: 'text/plain', content: '', body: '<p></p>' },
        { name: 'empty.json', mimeType: 'application/json', content: '', body: '<pre><code></code></pre>' },
    ])('$name shows nothing, so it previews as an empty page', async ({ name, mimeType, content, body }) => {
        const { res } = await uploadAndTextPreview(name, content, mimeType);
        expect(res.status).toBe(200);
        expect((await res.json()).body).toBe(body);
    });

    test('image file returns webp preview', async () => {
        const file = new File([TEST_PNG_BYTES], 'pixel.png', { type: 'image/png' });
        const uploaded = await driveUpload(token, ownerId, mountId, rootId, file);
        const res = await authedRequest(token, `/drive/${ownerId}/${mountId}/file/${uploaded.id}/preview`);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('image/webp');
        // Rasterised previews carry no sandbox CSP — it exists only for the scriptable SVG case.
        expect(res.headers.get('content-security-policy')).toBeNull();
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    });

    test('svg preview is served as-is under a sandbox CSP', async () => {
        // Served raw (no rasterisation) and rendered inline on the API origin, so a scriptable
        // upload must get the same sandbox CSP as /embed (serve-file.ts).
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>';
        const file = new File([svg], 'evil.svg', { type: 'image/svg+xml' });
        const uploaded = await driveUpload(token, ownerId, mountId, rootId, file);
        const res = await authedRequest(token, `/drive/${ownerId}/${mountId}/file/${uploaded.id}/preview`);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('image/svg+xml');
        expect(res.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        expect(await res.text()).toBe(svg);
    });

    // The address is relative, so it also holds behind a proxy that serves the API under a path.
    test('a video redirects to its own bytes, served inline', async () => {
        const file = new File(['fake video'], 'clip.mp4', { type: 'video/mp4' });
        const uploaded = await driveUpload(token, ownerId, mountId, rootId, file);
        const previewPath = `/drive/${ownerId}/${mountId}/file/${uploaded.id}/preview`;
        const res = await authedRequest(token, previewPath);
        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toBe('embed/preview');

        const target = new URL('embed/preview', `http://localhost${previewPath}`).pathname;
        const bytes = await authedRequest(token, target);
        expect(bytes.status).toBe(200);
        expect(bytes.headers.get('content-type')).toBe('video/mp4');
        expect(await bytes.text()).toBe('fake video');
    });

    test('unsupported file type returns 404', async () => {
        // Upload a file that has no preview support (non-image, non-text, non-video)
        const file = new File(['dummy'], 'data.woff2', { type: 'font/woff2' });
        const uploaded = await driveUpload(token, ownerId, mountId, rootId, file);
        const res = await authedRequest(token, `/drive/${ownerId}/${mountId}/file/${uploaded.id}/preview`);
        expect(res.status).toBe(404);
    });

    test('nonexistent file returns 404', async () => {
        const res = await authedRequest(
            token,
            `/drive/${ownerId}/${mountId}/file/00000000-0000-0000-0000-000000000000/preview`,
        );
        expect(res.status).toBe(404);
    });

    test('upload image generates thumbnail', async () => {
        const file = new File([TEST_PNG_BYTES], 'thumb-test.png', { type: 'image/png' });
        const uploaded = await driveUpload(token, ownerId, mountId, rootId, file);
        const path = await thumbnailed(uploaded.id);
        expect(path.thumbnail).toBe(`${uploaded.id}.webp`);
    });

    test('upload video generates thumbnail with duration', async () => {
        const { isFfmpegAvailable } = await import('../../lib/shared/video-thumbnail');
        if (!(await isFfmpegAvailable())) {
            console.warn('Skipping: ffmpeg not installed');
            return;
        }

        const fs = await import('node:fs/promises');
        const fixturePath = `${import.meta.dir}/../fixtures/tiny-video.mp4`;
        const bytes = await fs.readFile(fixturePath);
        const file = new File([new Uint8Array(bytes)], 'clip.mp4', { type: 'video/mp4' });
        const uploaded = await driveUpload(token, ownerId, mountId, rootId, file);
        // ffmpeg runs as a child process, so this one may take longer than the image.
        const path = await thumbnailed(uploaded.id, 4_000);

        expect(path.thumbnail).toBe(`${uploaded.id}.webp`);
        expect({ width: path.details?.width, height: path.details?.height }).toEqual({ width: 160, height: 120 });
        expect(path.details?.duration).toBeGreaterThan(1.9);
        expect(path.details?.duration).toBeLessThan(2.5);

        // Thumb endpoint serves the webp.
        const thumbRes = await authedRequest(token, `/drive/${ownerId}/${mountId}/thumb/${uploaded.id}.webp`);
        expect(thumbRes.status).toBe(200);
        expect(thumbRes.headers.get('content-type')).toBe('image/webp');
    });

    test("an empty document's text preview runs the transform once for two requests", async () => {
        const doc = await drivePost(token, ownerId, mountId, `folder/${rootId}/create/doc`, { fileName: 'Empty' });
        const run = spyOn(documentTransformRunner, 'run');
        try {
            for (let i = 0; i < 2; i++) {
                const res = await authedRequest(token, `/drive/${ownerId}/${mountId}/file/${doc.id}/text-preview`);
                expect(res.status).toBe(404);
            }
            expect(previewRuns(run, 'eigendoc')).toBe(1);
        } finally {
            run.mockRestore();
        }
    });
});

// A miss of someone who reads only through the link waits behind every member's job, signed in or not, so a burst of
// link views can't take the queue from the people the files are shared with.
describe("a visitor's preview miss", () => {
    const VCARD = 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Jane Doe\r\nEND:VCARD\r\n';
    const EML = 'From: ada@example.com\r\nTo: bob@example.com\r\nSubject: Hello\r\n\r\nA body.\r\n';
    const ICS =
        'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//test//EN\r\nBEGIN:VEVENT\r\nUID:1@test\r\nDTSTAMP:20260105T100000Z\r\n' +
        'DTSTART:20260105T100000Z\r\nDTEND:20260105T110000Z\r\nSUMMARY:Standup\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
    const PREVIEWED = [
        { route: 'text-preview', name: 'doc' },
        { route: 'vcard-preview', name: 'card.vcf', type: 'text/vcard', body: VCARD },
        { route: 'eml-preview', name: 'mail.eml', type: 'message/rfc822', body: EML },
        { route: 'ics-preview', name: 'cal.ics', type: 'text/calendar', body: ICS },
    ];

    let token: string;
    let ownerId: string;
    const mountId = 'default';
    let folderId: string;
    // A guest and a signed-in non-member read the folder only through its link, and a member reads it by name.
    let guestToken: string;
    let strangerToken: string;
    let memberToken: string;

    function visit(path: string): Promise<Response> {
        return app.handle(new Request(`http://localhost${path}`));
    }

    function previewUrl(route: string, pathId: string): string {
        return `/drive/${ownerId}/${mountId}/file/${pathId}/${route}`;
    }

    async function seed(entry: (typeof PREVIEWED)[number]): Promise<DrivePath> {
        const name = `${crypto.randomUUID()}-${entry.name}`;
        if (!entry.type) return drivePost(token, ownerId, mountId, `folder/${folderId}/create/doc`, { fileName: name });
        return driveUpload(token, ownerId, mountId, folderId, new File([entry.body], name, { type: entry.type }));
    }

    beforeAll(async () => {
        const ctx = await getTestContext();
        token = ctx.alice.user.sessionToken;
        ownerId = ctx.alice.user.id;
        const root = await driveGet(token, ownerId, mountId, 'root');
        folderId = (await drivePost(token, ownerId, mountId, `folder/${root.id}`, { folderName: 'Visitor Folder' })).id;
        const res = await authedRequest(token, `/drive/${ownerId}/${mountId}/path/${folderId}/acl`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                visibility: 'link',
                add: [{ id: ctx.charlie.user.email, read: true, write: false }],
            }),
        });
        expect(res.status).toBe(200);
        guestToken = (await createTestGuest('Link Guest')).sessionToken;
        strangerToken = ctx.bob.user.sessionToken;
        memberToken = ctx.charlie.user.sessionToken;
    });

    // A job these tests only read the priority of ends at once, as a canceled one does, so no child runs for it.
    function recordRuns() {
        return spyOn(documentTransformRunner, 'run').mockImplementation(async () => CANCELED);
    }

    // The visitors' misses take their place in the queue as held jobs, which stand where a child job would and run
    // nothing, until `visitorsDone`; a member's job runs a real child.
    function holdVisitorRuns(visitorsDone: Promise<void>) {
        const realRun = documentTransformRunner.run.bind(documentTransformRunner);
        const admitted = { visitors: 0 };
        const run = spyOn(documentTransformRunner, 'run').mockImplementation((request, opts) => {
            if (opts.priority === 'foreground') return realRun(request, opts);
            const held = documentTransformRunner.hold(async () => {
                await visitorsDone;
                return CANCELED;
            }, opts);
            admitted.visitors += 1;
            return held;
        });
        return { run, admitted };
    }

    // Each request's own calls are read, since a document's search reindex enqueues background jobs of its own.
    for (const entry of PREVIEWED) {
        test(`${entry.route} runs a visitor's miss in the background and a member's in the foreground`, async () => {
            const [forVisitor, forMember] = [await seed(entry), await seed(entry)];
            const run = recordRuns();
            const priorities = () => run.mock.calls.splice(0).map(([, opts]) => opts.priority);
            try {
                await visit(previewUrl(entry.route, forVisitor.id));
                const visitor = priorities();
                expect(visitor.length).toBeGreaterThan(0);
                expect(visitor.every((priority) => priority === 'background')).toBe(true);
                await authedRequest(token, previewUrl(entry.route, forMember.id));
                expect(priorities()).toContain('foreground');
            } finally {
                run.mockRestore();
            }
        });
    }

    test("a member's preview is served while visitors' misses fill the queue", async () => {
        const docs: DrivePath[] = [];
        for (let i = 0; i < 12; i++) docs.push(await seed(PREVIEWED[0]));
        const card = await seed(PREVIEWED[1]);
        const visitorsDone = Promise.withResolvers<void>();
        const { run, admitted } = holdVisitorRuns(visitorsDone.promise);
        let refused = 0;
        try {
            const visitors = docs.map(async (doc) => {
                const res = await visit(previewUrl('text-preview', doc.id));
                if (res.status === 503) refused += 1;
            });
            // Every visitor is queued or refused: one job runs and eight wait, past the wait a foreground job admits under.
            await eventually(async () => admitted.visitors + refused >= docs.length);
            const member = authedRequest(token, previewUrl('vcard-preview', card.id));
            await eventually(async () => run.mock.calls.some(([, opts]) => opts.priority === 'foreground'));
            visitorsDone.resolve();
            expect((await member).status).toBe(200);
            await Promise.all(visitors);
        } finally {
            visitorsDone.resolve();
            run.mockRestore();
        }
    });

    test("a member's miss on the file a visitor's miss is building starts its own build", async () => {
        const card = await seed(PREVIEWED[1]);
        const real = documentTransformRunner.run.bind(documentTransformRunner);
        const gate = Promise.withResolvers<void>();
        const started: TransformPriority[] = [];
        const run = spyOn(documentTransformRunner, 'run').mockImplementation(async (request, opts) => {
            started.push(opts.priority);
            if (opts.priority === 'background') await gate.promise;
            return real(request, opts);
        });
        try {
            const visitor = visit(previewUrl('vcard-preview', card.id));
            await eventually(async () => started.includes('background'));
            const member = authedRequest(memberToken, previewUrl('vcard-preview', card.id));
            // A member who joined the visitor's held build would start no job of their own and wait on the gate.
            await eventually(async () => started.includes('foreground'), "the member's own build", 10_000);
            expect((await member).status).toBe(200);
            gate.resolve();
            expect((await visitor).status).toBe(200);
        } finally {
            gate.resolve();
            run.mockRestore();
        }
    });
    for (const entry of PREVIEWED) {
        test(`${entry.route} runs a miss in the background for whoever reads only through the link`, async () => {
            const readers = [
                ['a guest', guestToken, 'background'],
                ['a non-member', strangerToken, 'background'],
                ['a member', memberToken, 'foreground'],
                ['the owner', token, 'foreground'],
            ] as const;
            const files = await Promise.all(readers.map(() => seed(entry)));
            const run = recordRuns();
            const priorities = () => run.mock.calls.splice(0).map(([, opts]) => opts.priority);
            try {
                for (const [i, [who, reader, expected]] of readers.entries()) {
                    await authedRequest(reader, previewUrl(entry.route, files[i].id));
                    const seen = priorities();
                    expect([who, seen.length > 0]).toEqual([who, true]);
                    if (expected === 'background') expect([who, seen.includes('foreground')]).toEqual([who, false]);
                    else expect([who, seen.includes('foreground')]).toEqual([who, true]);
                }
            } finally {
                run.mockRestore();
            }
        });
    }

    test("a member's preview is served while a signed-in guest's misses fill the queue", async () => {
        const docs: DrivePath[] = [];
        for (let i = 0; i < 20; i++) docs.push(await seed(PREVIEWED[0]));
        const card = await seed(PREVIEWED[1]);
        const guestsDone = Promise.withResolvers<void>();
        const { run, admitted } = holdVisitorRuns(guestsDone.promise);
        let refused = 0;
        try {
            const guests = docs.map(async (doc) => {
                const res = await authedRequest(guestToken, previewUrl('text-preview', doc.id));
                if (res.status === 503) refused += 1;
            });
            await eventually(async () => admitted.visitors + refused >= docs.length);
            const members = Promise.all(
                Array.from({ length: 5 }, () => authedRequest(memberToken, previewUrl('vcard-preview', card.id))),
            );
            await eventually(async () => run.mock.calls.some(([, opts]) => opts.priority === 'foreground'));
            guestsDone.resolve();
            expect((await members).map((res) => res.status)).toEqual([200, 200, 200, 200, 200]);
            await Promise.all(guests);
        } finally {
            guestsDone.resolve();
            run.mockRestore();
        }
    });

    // The priority reads the file's ancestors and the reader's teams, which a cached answer never needs.
    for (const entry of PREVIEWED) {
        test(`${entry.route} decides no priority for a cached answer`, async () => {
            const file = await seed(entry);
            await authedRequest(memberToken, previewUrl(entry.route, file.id));
            const breadCrumb = spyOn(SharedDrive.prototype, 'breadCrumb');
            try {
                const res = await authedRequest(memberToken, previewUrl(entry.route, file.id));
                expect(res.status).toBe(entry.type ? 200 : 404);
                expect(breadCrumb).not.toHaveBeenCalled();
            } finally {
                breadCrumb.mockRestore();
            }
        });
    }

    // Slow: three real exports, each a transform child of about two seconds.
    test.skipIf(!runSlow)('an export runs in the background for whoever reads only through the link', async () => {
        const readers = [
            ['a guest', guestToken, 'background'],
            ['a member', memberToken, 'foreground'],
            ['the owner', token, 'foreground'],
        ] as const;
        const docs = await Promise.all(readers.map(() => seed(PREVIEWED[0])));
        const run = spyOn(documentTransformRunner, 'run');
        try {
            for (const [i, [who, reader, expected]] of readers.entries()) {
                const res = await authedRequest(reader, previewUrl('export/html', docs[i].id));
                expect([who, res.status]).toEqual([who, 200]);
                const exports = run.mock.calls.splice(0).filter(([request]) => request.kind === 'export');
                expect([who, exports.map(([, opts]) => opts.priority)]).toEqual([who, [expected]]);
            }
        } finally {
            run.mockRestore();
        }
    });

    // Slow: the members' three exports and a preview each run a transform child, about two seconds apiece.
    test.skipIf(!runSlow)(
        "a member's export and preview are served while a signed-in guest's exports fill the queue",
        async () => {
            const docs: DrivePath[] = [];
            for (let i = 0; i < 12; i++) docs.push(await seed(PREVIEWED[0]));
            const [memberDoc, memberPreview] = [await seed(PREVIEWED[0]), await seed(PREVIEWED[0])];
            const guestsDone = Promise.withResolvers<void>();
            const { run, admitted } = holdVisitorRuns(guestsDone.promise);
            let refused = 0;
            try {
                const guests = docs.map(async (doc) => {
                    const res = await authedRequest(guestToken, previewUrl('export/html', doc.id));
                    if (res.status === 503) refused += 1;
                });
                await eventually(async () => admitted.visitors + refused >= docs.length);
                const members = Promise.all([
                    ...Array.from({ length: 3 }, () =>
                        authedRequest(memberToken, previewUrl('export/html', memberDoc.id)),
                    ),
                    ...Array.from({ length: 2 }, () =>
                        authedRequest(memberToken, previewUrl('text-preview', memberPreview.id)),
                    ),
                ]);
                await eventually(async () => run.mock.calls.some(([, opts]) => opts.priority === 'foreground'));
                guestsDone.resolve();
                // An empty document has no text preview, so its answer is a 404 rather than the queue's 503.
                expect((await members).map((res) => res.status)).toEqual([200, 200, 200, 404, 404]);
                await Promise.all(guests);
            } finally {
                guestsDone.resolve();
                run.mockRestore();
            }
        },
    );
});

// A WebP file opens with RIFF, four bytes of length, then WEBP.
function webpMagic(data: Uint8Array): string[] {
    const text = (from: number) => Buffer.from(data.subarray(from, from + 4)).toString('latin1');
    return [text(0), text(8)];
}

describe('generateImagePreview', () => {
    const tmpDir = mkdtempSync('/tmp/eigen-preview-test-');
    restoreEnvAfterEach(['TMPDIR']);

    async function writeTempFile(name: string, data: Buffer): Promise<string> {
        const { mkdirSync } = await import('node:fs');
        mkdirSync(tmpDir, { recursive: true });
        const filePath = `${tmpDir}/${name}`;
        await Bun.write(filePath, data);
        return filePath;
    }

    test('converts PNG file to WebP and returns dimensions', async () => {
        const pngBytes = Buffer.from(TEST_PNG_BYTES);
        const filePath = await writeTempFile('test.png', pngBytes);
        const result = present(
            await generateImagePreview(filePath, 'image/png', 'test.png', 'test-png'),
            'the png preview',
        );
        expect({ width: result.width, height: result.height }).toEqual({ width: 4, height: 4 });
        expect(webpMagic(result.data)).toEqual(['RIFF', 'WEBP']);
    });

    // Only exiftool and ffmpeg need a file on disk, so a full or missing temp folder costs a plain image nothing.
    test('converts an image sharp reads without a temp folder', async () => {
        process.env['TMPDIR'] = join(tmpDir, 'missing');
        const image = await generateImagePreview(Buffer.from(TEST_PNG_BYTES), 'image/png', 'test.png', 'test-no-tmp');
        expect(webpMagic(present(image, 'the png preview').data)).toEqual(['RIFF', 'WEBP']);
    });

    test('returns null for non-image mime', async () => {
        const filePath = await writeTempFile('file.txt', Buffer.from('not an image'));
        const result = await generateImagePreview(filePath, 'text/plain', 'file.txt', 'test-txt');
        expect(result).toBeNull();
    });

    test('returns null for corrupt image data', async () => {
        const filePath = await writeTempFile('bad.png', Buffer.from('not valid png data'));
        const result = await generateImagePreview(filePath, 'image/png', 'bad.png', 'test-bad');
        expect(result).toBeNull();
    });

    test('respects maxSize option', async () => {
        const sharp = (await import('sharp')).default;
        const largePng = await sharp({
            create: { width: 100, height: 100, channels: 3, background: { r: 255, g: 0, b: 0 } },
        })
            .png()
            .toBuffer();

        const filePath = await writeTempFile('large.png', largePng);
        const result = present(
            await generateImagePreview(filePath, 'image/png', 'large.png', 'test-large', { maxSize: 32 }),
            'the large png preview',
        );
        expect({ width: result.width, height: result.height }).toEqual({ width: 100, height: 100 });

        const meta = await sharp(result.data).metadata();
        expect({ width: meta.width, height: meta.height }).toEqual({ width: 32, height: 32 });
    });
});

describe('isVideoCandidate', () => {
    test('video/* MIME types are candidates', () => {
        expect(isVideoCandidate('video/mp4')).toBe(true);
        expect(isVideoCandidate('video/quicktime')).toBe(true);
        expect(isVideoCandidate('video/webm')).toBe(true);
        expect(isVideoCandidate('video/x-matroska')).toBe(true);
    });

    test('non-video MIME types are not candidates', () => {
        expect(isVideoCandidate('image/png')).toBe(false);
        expect(isVideoCandidate('application/pdf')).toBe(false);
        expect(isVideoCandidate('text/plain')).toBe(false);
        expect(isVideoCandidate('')).toBe(false);
    });
});

describe('saveThumbnail (video)', () => {
    const fixtureDir = `${import.meta.dir}/../fixtures`;
    const thumbsDir = mkdtempSync('/tmp/eigen-video-thumbs-test-');

    test('generates a webp thumbnail for an mp4', async () => {
        const { isFfmpegAvailable } = await import('../../lib/shared/video-thumbnail');
        if (!(await isFfmpegAvailable())) {
            console.warn('Skipping: ffmpeg not installed');
            return;
        }

        const result = await saveThumbnail(
            thumbsDir,
            'video-test-pathid',
            `${fixtureDir}/tiny-video.mp4`,
            'video/mp4',
            'tiny-video.mp4',
            new AbortController().signal,
        );

        expect({ fileName: result?.fileName, width: result?.width, height: result?.height }).toEqual({
            fileName: 'video-test-pathid.webp',
            width: 160,
            height: 120,
        });
        expect(result?.duration).toBeGreaterThan(1.9);
        expect(result?.duration).toBeLessThan(2.5);

        const file = Bun.file(`${thumbsDir}/video-test-pathid.webp`);
        expect(webpMagic(new Uint8Array(await file.arrayBuffer()))).toEqual(['RIFF', 'WEBP']);
    });
});

// A Drive grid and a Slides rail draw the thumbnail, so an animated GIF must not play there; its preview still does.
describe('saveThumbnail (animated GIF)', () => {
    const thumbsDir = mkdtempSync('/tmp/eigen-gif-thumbs-test-');

    test('writes a still of the first frame', async () => {
        const frame = (red: number) =>
            sharp({ create: { width: 8, height: 8, channels: 3, background: { r: red, g: 0, b: 0 } } })
                .png()
                .toBuffer();
        const gif = await sharp([await frame(255), await frame(0)], { join: { animated: true } })
            .gif()
            .toBuffer();

        const result = await saveThumbnail(
            thumbsDir,
            'gif-test-pathid',
            gif,
            'image/gif',
            'party.gif',
            new AbortController().signal,
        );

        expect(result?.fileName).toBe('gif-test-pathid.webp');
        const thumb = await sharp(join(thumbsDir, 'gif-test-pathid.webp')).metadata();
        expect(thumb.format).toBe('webp');
        expect(thumb.pages).toBeUndefined();
    });
});

describe('isExiftoolCandidate', () => {
    test('standard image mimes are candidates', () => {
        expect(isExiftoolCandidate('image/png', 'test.png')).toBe(true);
        expect(isExiftoolCandidate('image/jpeg', 'test.jpg')).toBe(true);
        expect(isExiftoolCandidate('image/webp', 'test.webp')).toBe(true);
        expect(isExiftoolCandidate('image/heic', 'test.heic')).toBe(true);
        expect(isExiftoolCandidate('image/vnd.adobe.photoshop', 'test.psd')).toBe(true);
    });

    test('exiftool extensions are candidates even with non-image mime', () => {
        expect(isExiftoolCandidate('application/photoshop', 'test.psd')).toBe(true);
        expect(isExiftoolCandidate('application/octet-stream', 'photo.cr2')).toBe(true);
        expect(isExiftoolCandidate('application/octet-stream', 'photo.heic')).toBe(true);
    });

    test('non-image types without exiftool extensions are not candidates', () => {
        expect(isExiftoolCandidate('text/plain', 'file.txt')).toBe(false);
        expect(isExiftoolCandidate('video/mp4', 'clip.mp4')).toBe(false);
        expect(isExiftoolCandidate('font/woff2', 'font.woff2')).toBe(false);
        expect(isExiftoolCandidate('application/pdf', 'doc.pdf')).toBe(false);
    });
});

// Each write leaves one version of each kind of a path behind, and never touches another path's. The kind is the
// extension, so a format bump within a kind prunes the earlier format.
describe('a written preview', () => {
    test("prunes the older versions of its kind and keeps its path's other kinds and other paths", async () => {
        const bytes = Buffer.from('current');
        const { mount, path } = await previewMount('prune-old-versions', 'notes.txt', 'text/plain', bytes);
        const other = `00000000-0000-0000-0000-000000000000-100.${TEXT_FORMAT}.json`;
        const screen = `${path.id}-100.screen.webp`;
        const state = `${path.id}-epoch.0.1.${COLLAB_STATE_FORMAT}.yjs`;
        const olderFormat = `${path.id}-100.f1.json`;
        for (const name of [screen, state, other]) writeFileSync(join(mount.previewsDir, name), 'x');
        for (const name of [olderFormat, `${olderFormat}.failed`, `${path.id}-100.${VCARD_FORMAT}.json`]) {
            writeFileSync(join(mount.previewsDir, name), '{}');
        }

        expect((await getTextPreview(mount, path, foreground))?.value.body).toContain('current');
        const kept = await eventually(async () => {
            const ofPath = readdirSync(mount.previewsDir).filter((name) => name.startsWith(`${path.id}-`));
            return ofPath.length === 3 ? ofPath.sort() : undefined;
        }, 'the prune of older versions');
        expect(kept).toEqual([state, screen, `${path.id}-${path.updatedAt.getTime()}.${TEXT_FORMAT}.json`].sort());
        expect(readdirSync(mount.previewsDir)).toContain(other);
    });

    // A copy cached before the inliner changed what it may take in holds what it took then, under the same stamp.
    test('an svg screen preview cached under the untagged name is not served, and the new one prunes it', async () => {
        const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>');
        const { mount, path } = await previewMount('svg-untagged-name', 'drawing.svg', 'image/svg+xml', svg);
        const untagged = `${path.id}-${path.updatedAt.getTime()}.screen.svg`;
        writeFileSync(join(mount.previewsDir, untagged), '<svg>a neighbour inlined by the old renderer</svg>');

        const served = await getScreenPreview(mount, path);
        if (served?.type !== 'image') throw new Error('no svg screen preview');
        expect(served.data.toString()).toBe(svg.toString());
        await eventually(
            async () => (readdirSync(mount.previewsDir).includes(untagged) ? undefined : true),
            'the prune of the untagged copy',
        );
    });

    // Another version's write prunes this one's file at any moment, such as between a look at the file and its read.
    test('a screen preview whose file goes as it is read is made again', async () => {
        const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="2" height="2"/></svg>');
        const { mount, path } = await previewMount('svg-pruned-at-read', 'drawing.svg', 'image/svg+xml', svg);
        expect((await getScreenPreview(mount, path))?.type).toBe('image');
        const cached = readdirSync(mount.previewsDir).find((name) => name.endsWith('.svg'));
        if (!cached) throw new Error('no cached svg');
        const reads = spyOn(mount, 'readBytes');
        const open = pruneAtOpen(join(mount.previewsDir, cached));
        try {
            const served = await getScreenPreview(mount, path);
            if (served?.type !== 'image') throw new Error('no svg screen preview');
            expect(served.data.toString()).toBe(svg.toString());
            expect(reads).toHaveBeenCalledTimes(1);
        } finally {
            open.mockRestore();
            reads.mockRestore();
        }
    });
});

// The cache file is removed just before it is opened, as a prune running beside the request would.
function pruneAtOpen(cacheFile: string) {
    const createReadStream = nodeFs.createReadStream;
    return spyOn(nodeFs, 'createReadStream').mockImplementation((file, options) => {
        if (file === cacheFile) rmSync(cacheFile, { force: true });
        return createReadStream(file, options);
    });
}

async function previewMount(name: string, fileName: string, mimeType: string, bytes: Uint8Array) {
    const tmpDir = mkdtempSync(`/tmp/eigen-${name}-`);
    const mount = await Mount.open(
        'test-owner-id',
        tmpDir,
        createTestMountConfig(name, 'local-key'),
        createGetLocalDatabase(tmpDir),
    );
    await mount.init();
    const root = await mount.getRootFolder();
    if (!root) throw new Error('no root folder');
    const fileId = await seedFile(mount, root.id, fileName, mimeType, bytes.length, bytes);
    return { mount, path: await mount.getActivePath(fileId) };
}

function vcard(name: string): string {
    return `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:${name}\r\nEND:VCARD\r\n`;
}

describe('the preview of a plain file', () => {
    test.each([
        { fileName: 'notes.txt', mimeType: 'text/plain', preview: getTextPreview, content: (name: string) => name },
        { fileName: 'team.vcf', mimeType: 'text/vcard', preview: getVCardPreview, content: vcard },
    ])('an overwritten $fileName answers its own version, not the one before', async (file) => {
        const { fileName, mimeType, preview, content } = file;
        const bytes = Buffer.from(content('Before'));
        const { mount, path } = await previewMount('overwritten-file', fileName, mimeType, bytes);
        const first = await preview(mount, { ...path, updatedAt: new Date(1000) }, foreground);
        expect(JSON.stringify(first?.value)).toContain('Before');

        await overwriteFile(mount, path.id, Buffer.from(content('After')));
        const second = await preview(mount, { ...path, updatedAt: new Date(2000) }, foreground);
        expect(second?.stale).toBe(false);
        expect(JSON.stringify(second?.value)).toContain('After');
    });

    test('a file past the preview ceiling has no preview, and its bytes are never read', async () => {
        const { mkdirSync } = await import('node:fs');
        const tmpDir = mkdtempSync('/tmp/eigen-oversize-text-test-');
        mkdirSync(tmpDir, { recursive: true });

        const config = createTestMountConfig('test-oversize-text', 'local-key');
        const mount = await Mount.open('test-owner-id', tmpDir, config, createGetLocalDatabase(tmpDir));
        await mount.init();
        const rootId = (await mount.getRootFolder()).id;

        const bytes = Buffer.alloc(TEXT_PREVIEW_MAX_BYTES + 1, 'x');
        const fileId = await seedFile(mount, rootId, 'huge.txt', 'text/plain', bytes.length, bytes);
        const path = await mount.getActivePath(fileId);

        // The row's size decides, so the decode and the highlighter are spared the read as well.
        const readFile = spyOn(mount, 'readFile');
        expect(await getTextPreview(mount, path, foreground)).toBeNull();
        expect(readFile).not.toHaveBeenCalled();
        readFile.mockRestore();
    });

    test('an uploaded file wearing a collab mime still previews as the file it is', async () => {
        // mimeType is caller-controlled on upload; only the CONTAINER type says a path is a collab
        // document. Dispatching on the mime alone sent a plain text file into the Yjs preview path,
        // where it fails and loses the plaintext preview it should have had.
        const { mkdirSync } = await import('node:fs');
        const tmpDir = mkdtempSync('/tmp/eigen-mime-spoof-test-');
        mkdirSync(tmpDir, { recursive: true });

        const config = createTestMountConfig('test-mime-spoof', 'local-key');
        const mount = await Mount.open('test-owner-id', tmpDir, config, createGetLocalDatabase(tmpDir));
        await mount.init();
        const rootId = (await mount.getRootFolder()).id;

        const bytes = Buffer.from('plain text pretending to be a deck');
        const fileId = await seedFile(mount, rootId, 'deck.txt', 'text/plain', bytes.length, bytes);
        const path = await mount.getActivePath(fileId);

        const served = await getTextPreview(mount, { ...path, mimeType: DRIVE_MIME_SLIDES }, foreground);
        expect(served?.value.body).toContain('plain text pretending to be a deck');
        // And it is labelled as what it is: the deck mode would draw this body inside a slide frame.
        expect(served?.value.mode).toBe('plaintext');
    });
});

// A document of its own, since only a document answers with an older body. An empty drawing previews as an empty page.
async function emptyDrawing() {
    const { sessionToken, id } = (await getTestContext()).alice.user;
    const root = await driveGet(sessionToken, id, 'default', 'root');
    const drawing = await drivePost(sessionToken, id, 'default', `folder/${root.id}/create/vector`, {
        fileName: `Drawing ${crypto.randomUUID()}`,
    });
    return (await getHome(id)).drive.resolveFile('default', drawing.id);
}

type RunSpy = ReturnType<typeof spyOn<typeof documentTransformRunner, 'run'>>;

// Search extracts share the runner, and the extract of another test's .vcf is itself a preview job, so only the previews
// of the document's own type count.
function previewRuns(run: RunSpy, documentType: CollabPreviewJob['documentType']): number {
    return run.mock.calls.filter(([request]) => request.kind === 'preview' && request.documentType === documentType)
        .length;
}

// A vCard's own previews, which these tests read in the foreground, as an extract runs in the background.
function vcardRuns(run: RunSpy): number {
    return run.mock.calls.filter(
        ([request, { priority }]) =>
            request.kind === 'preview' && request.documentType === 'vcard' && priority === 'foreground',
    ).length;
}

// The priorities of the text files' own jobs. No search extract is one.
function textRuns(run: RunSpy): TransformPriority[] {
    return run.mock.calls.flatMap(([request, { priority }]) => (request.kind === 'text-body' ? [priority] : []));
}

// A folder grid asks for one file's preview many times at once: whatever its kind, it is built once and then read back.
describe('one generation per preview', () => {
    test('two requests for an uncached image start one generation, and a cached one starts none', async () => {
        const { mount, path } = await previewMount('one-image-generation', 'photo.png', 'image/png', TEST_PNG_BYTES);
        const readFile = spyOn(mount, 'readFile');
        try {
            const [a, b] = await Promise.all([getScreenPreview(mount, path), getScreenPreview(mount, path)]);
            expect(a?.type).toBe('image');
            expect(b?.type).toBe('image');
            expect(readFile).toHaveBeenCalledTimes(1);

            expect((await getScreenPreview(mount, path))?.type).toBe('image');
            expect(readFile).toHaveBeenCalledTimes(1);
        } finally {
            readFile.mockRestore();
        }
    });

    test('two requests for an uncached text preview start one generation, and a cached one starts none', async () => {
        const bytes = Buffer.from('shared body');
        const { mount, path } = await previewMount('one-text-generation', 'notes.txt', 'text/plain', bytes);
        const readBytes = spyOn(mount, 'readBytes');
        try {
            const [a, b] = await Promise.all([
                getTextPreview(mount, path, foreground),
                getTextPreview(mount, path, foreground),
            ]);
            expect(a?.value.body).toContain('shared body');
            expect(b?.value.body).toContain('shared body');
            expect(readBytes).toHaveBeenCalledTimes(1);

            const cached = await getTextPreview(mount, path, foreground);
            expect(cached?.stale).toBe(false);
            expect(readBytes).toHaveBeenCalledTimes(1);
        } finally {
            readBytes.mockRestore();
        }
    });

    test('a request still looking for an older body when another finishes reads the written file', async () => {
        const { mount, path } = await emptyDrawing();
        const run = spyOn(documentTransformRunner, 'run');
        const { promise: firstDone, resolve: releaseSecond } = Promise.withResolvers<void>();
        const realReaddir = fsPromises.readdir;
        let listings = 0;
        // The request that lists the previews second waits there until the other has its preview. Either can list first,
        // since each reads the cache before it lists.
        const readdir = spyOn(fsPromises, 'readdir').mockImplementation((async (dir: string) => {
            if (dir === mount.previewsDir) listings += 1;
            if (dir === mount.previewsDir && listings === 2) await firstDone;
            return realReaddir(dir);
        }) as typeof fsPromises.readdir);
        try {
            const requests = [getTextPreview(mount, path, foreground), getTextPreview(mount, path, foreground)];
            const first = await Promise.race(requests);
            expect(first?.value.body).toContain('canvas-page');
            releaseSecond();
            for (const served of await Promise.all(requests)) expect(served).toEqual(first);
            expect(previewRuns(run, 'eigenvector')).toBe(1);
        } finally {
            releaseSecond();
            readdir.mockRestore();
            run.mockRestore();
        }
    });
});

// A job that ran out of time or memory will again for the same version, and each rerun holds the only transform slot
// for its deadline: the version is remembered as failed and answers the 404 it answered the first time, until it changes.
describe('a failed preview', () => {
    function vcardMount(name: string) {
        return previewMount(name, 'team.vcf', 'text/vcard', Buffer.from(vcard('Jane Doe')));
    }

    function failRuns(code: 'timeout' | 'out-of-memory' | 'crashed') {
        return spyOn(documentTransformRunner, 'run').mockImplementation(async () => ({
            ok: false as const,
            error: { code, message: 'Document transform failed' },
        }));
    }

    test.each(['timeout', 'out-of-memory'] as const)(
        'one that hit %s is not run again until the file changes',
        async (code) => {
            const { mount, path } = await vcardMount(`failed-preview-${code}`);
            const run = failRuns(code);
            const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
            try {
                const v1 = { ...path, updatedAt: new Date(1000) };
                expect(await getVCardPreview(mount, v1, foreground)).toBeNull();
                expect(await getVCardPreview(mount, v1, foreground)).toBeNull();
                expect(vcardRuns(run)).toBe(1);

                expect(await getVCardPreview(mount, { ...path, updatedAt: new Date(2000) }, foreground)).toBeNull();
                expect(vcardRuns(run)).toBe(2);
            } finally {
                errorSpy.mockRestore();
                run.mockRestore();
            }
        },
    );

    // Host pressure passes and a crash gets fixed, so a failure is remembered for an hour, not for as long as the file.
    test('a failure older than an hour runs again', async () => {
        const { mount, path } = await vcardMount('failed-preview-expired');
        const run = failRuns('timeout');
        const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
        try {
            expect(await getVCardPreview(mount, path, foreground)).toBeNull();
            const marker = readdirSync(mount.previewsDir).find((name) => name.endsWith('.failed'));
            if (!marker) throw new Error('no marker');
            const hourAgo = new Date(Date.now() - 61 * 60 * 1000);
            utimesSync(join(mount.previewsDir, marker), hourAgo, hourAgo);
            expect(await getVCardPreview(mount, path, foreground)).toBeNull();
            expect(vcardRuns(run)).toBe(2);
        } finally {
            errorSpy.mockRestore();
            run.mockRestore();
        }
    });

    // A crash is a broken install or a failed spawn, not this version of the file.
    test('one that crashed runs again on the next view', async () => {
        const { mount, path } = await vcardMount('failed-preview-crashed');
        const run = failRuns('crashed');
        const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
        try {
            expect(await getVCardPreview(mount, path, foreground)).toBeNull();
            expect(await getVCardPreview(mount, path, foreground)).toBeNull();
            expect(vcardRuns(run)).toBe(2);
        } finally {
            errorSpy.mockRestore();
            run.mockRestore();
        }
    });

    test('a regeneration that timed out keeps serving the older body without running again', async () => {
        const { mount, path } = await emptyDrawing();
        const version = (seconds: number) => ({ ...path, updatedAt: new Date(seconds * 1000) });
        const first = present(await getTextPreview(mount, version(1), foreground), 'the first preview');
        expect(first.value.body).toContain('canvas-page');

        const run = failRuns('timeout');
        const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
        const failed = (seconds: number) => {
            const marker = `${path.id}-${seconds}000.${TEXT_FORMAT}.json.failed`;
            return eventually(async () => readdirSync(mount.previewsDir).includes(marker), `the marker ${marker}`);
        };
        const older = { ...first, stale: true };
        try {
            expect(await getTextPreview(mount, version(2), foreground)).toEqual(older);
            await failed(2);
            expect(await getTextPreview(mount, version(2), foreground)).toEqual(older);
            // A rerun would start after the answer, so the run of a version asked for later is the fence.
            expect(await getTextPreview(mount, version(3), foreground)).toEqual(older);
            await failed(3);
            expect(previewRuns(run, 'eigenvector')).toBe(2);
        } finally {
            errorSpy.mockRestore();
            run.mockRestore();
        }
    });
});

// A code or a Markdown file renders in a child, one of the document runner's jobs. Its text shows whatever happens to
// that job.
describe('a text file whose rendering fails', () => {
    const CODE = 'const a = "<b>";';
    const files = [
        {
            fileName: 'a.js',
            mimeType: 'text/javascript',
            plain: '<pre><code>const a = &quot;&lt;b&gt;&quot;;</code></pre>',
        },
        { fileName: 'a.md', mimeType: 'text/markdown', plain: '<p>const a = &quot;&lt;b&gt;&quot;;</p>' },
    ];

    function answerRuns(error: TransformError) {
        return spyOn(documentTransformRunner, 'run').mockImplementation(async () => ({ ok: false as const, error }));
    }

    test.each(
        files.flatMap((file) => (['timeout', 'out-of-memory', 'crashed'] as const).map((code) => ({ ...file, code }))),
    )('$fileName after $code shows its escaped text, and is not rendered again', async (row) => {
        const { fileName, mimeType, plain, code } = row;
        const { mount, path } = await previewMount(`plain-${fileName}-${code}`, fileName, mimeType, Buffer.from(CODE));
        const run = answerRuns({ code, message: 'Document transform failed' });
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        try {
            for (let i = 0; i < 2; i++) {
                expect((await getTextPreview(mount, path, foreground))?.value.body).toBe(plain);
            }
            expect(textRuns(run)).toEqual(['foreground']);
        } finally {
            warn.mockRestore();
            run.mockRestore();
        }
    });

    test('a child that never took the job answers busy, and the next open renders', async () => {
        const { mount, path } = await previewMount('text-busy', 'a.js', 'text/javascript', Buffer.from(CODE));
        const run = answerRuns({ code: 'crashed', message: 'Document transform failed', beforeAck: true });
        try {
            const refused = await rejectionOf(getTextPreview(mount, path, foreground));
            expect(refused).toMatchObject({ status: 503, message: BUSY_MESSAGE });
        } finally {
            run.mockRestore();
        }
        expect((await getTextPreview(mount, path, foreground))?.value.body).toContain('hljs-keyword');
    });

    test('a file whose colored markup would be too large shows its text', async () => {
        const text = `[${'1,'.repeat(130_000)}1]`;
        const { mount, path } = await previewMount('text-large', 'a.json', 'application/json', Buffer.from(text));
        expect((await getTextPreview(mount, path, foreground))?.value.body).toBe(`<pre><code>${text}</code></pre>`);
    });

    test('a file renders at the priority of its reader, and a .txt needs no job', async () => {
        const run = spyOn(documentTransformRunner, 'run');
        try {
            const code = await previewMount('text-priority', 'a.js', 'text/javascript', Buffer.from(CODE));
            await getTextPreview(code.mount, code.path, async () => 'background');
            expect(textRuns(run)).toEqual(['background']);

            const text = await previewMount('text-no-job', 'a.txt', 'text/plain', Buffer.from(CODE));
            await getTextPreview(text.mount, text.path, foreground);
            expect(textRuns(run)).toEqual(['background']);
        } finally {
            run.mockRestore();
        }
    });
});

// A .vcf previews as the contact cards it holds, served as JSON the overlay and the drive hero render
// (PREVIEWS.md). The parse itself is covered in vcard-preview.test.ts; this pins what the route answers.
describe('vCard preview route', () => {
    let token: string;
    let ownerId: string;
    const mountId = 'default';
    let rootId: string;

    beforeAll(async () => {
        const ctx = await getTestContext();
        token = ctx.alice.user.sessionToken;
        ownerId = ctx.alice.user.id;
        const root = await driveGet(token, ownerId, mountId, 'root');
        rootId = root.id;
    });

    async function uploadVCard(name: string, content: string) {
        const file = new File([content], name, { type: 'text/vcard' });
        return await driveUpload(token, ownerId, mountId, rootId, file);
    }

    // The birthday is served as the date-only string it is on the card: the client reads this route
    // through the no-revival treaty, and a Date here would reach ContactDetailCard's formatDateOnly.
    test('serves the cards a file holds, with their categories and a date-only birthday', async () => {
        const content =
            'BEGIN:VCARD\r\nVERSION:3.0\r\nN:Doe;Jane;;;\r\nFN:Jane Doe\r\nEMAIL:jane@example.com\r\nBDAY:1984-03-21\r\nCATEGORIES:Work\r\nEND:VCARD\r\n';
        const uploaded = await uploadVCard('team.vcf', content);

        const res = await authedRequest(token, `/drive/${ownerId}/${mountId}/file/${uploaded.id}/vcard-preview`);
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data).toEqual({
            cards: [
                {
                    contact: {
                        id: '',
                        etag: '',
                        firstName: 'Jane',
                        lastName: 'Doe',
                        email: ['jane@example.com'],
                        phone: [],
                        company: '',
                        jobTitle: '',
                        address: [],
                        birthday: '1984-03-21',
                        notes: '',
                        labels: [],
                    },
                    categories: ['Work'],
                },
            ],
            dropped: 0,
            total: 1,
        });
    });

    test('a file over the import ceiling is refused before its bytes are read', async () => {
        // The stored size is what the route admits on, so a small file claiming a large one still 413s.
        const bytes = Buffer.from('BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Jane Doe\r\nEND:VCARD\r\n');
        const seed = await uploadVCard('seed-for-mount.vcf', bytes.toString());
        const home = await getHome(ownerId);
        const { mount } = await home.drive.resolveFile(mountId, seed.id);
        const hugeId = await seedFile(mount, rootId, 'huge.vcf', 'text/vcard', VCARD_MAX_BYTES + 1, bytes);

        const res = await authedRequest(token, `/drive/${ownerId}/${mountId}/file/${hugeId}/vcard-preview`);
        expect(res.status).toBe(413);
    });

    test('a file that is not a vCard is refused outright', async () => {
        const file = new File(['ford prefect'], 'notes.txt', { type: 'text/plain' });
        const uploaded = await driveUpload(token, ownerId, mountId, rootId, file);

        const res = await authedRequest(token, `/drive/${ownerId}/${mountId}/file/${uploaded.id}/vcard-preview`);
        expect(res.status).toBe(400);
    });
});

// An .eml previews as the message it holds, served as JSON the overlay renders (PREVIEWS.md). The parse
// and the sanitizer are covered in eml-preview.test.ts; this pins what the route answers.
describe('eml preview route', () => {
    let token: string;
    let ownerId: string;
    const mountId = 'default';
    let rootId: string;

    const MESSAGE = [
        'From: Ada Lovelace <ada@external.com>',
        'To: alice@example.com',
        'Subject: Engine notes',
        'Date: Tue, 15 Aug 2026 10:30:00 +0000',
        'MIME-Version: 1.0',
        'Content-Type: text/html; charset=utf-8',
        '',
        '<p>The engine <img src="https://tracker.example/pixel.png"> weaves patterns.</p>',
        '',
    ].join('\r\n');

    beforeAll(async () => {
        const ctx = await getTestContext();
        token = ctx.alice.user.sessionToken;
        ownerId = ctx.alice.user.id;
        const root = await driveGet(token, ownerId, mountId, 'root');
        rootId = root.id;
    });

    async function uploadEml(name: string, content: string) {
        const file = new File([content], name, { type: EML_MIME });
        return await driveUpload(token, ownerId, mountId, rootId, file);
    }

    const previewUrl = (pathId: string) => `/drive/${ownerId}/${mountId}/file/${pathId}/eml-preview`;

    test('serves the message headers and a body that fetches nothing', async () => {
        const uploaded = await uploadEml('notes.eml', MESSAGE);

        const res = await authedRequest(token, previewUrl(uploaded.id));
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe('private, no-cache');
        const data = await res.json();
        expect(data.subject).toBe('Engine notes');
        expect(data.from.value[0].address).toBe('ada@external.com');
        // A date-shaped string, not a Date: the route is read through the no-revival treaty.
        expect(data.date).toBe('2026-08-15T10:30:00.000Z');
        expect(data.html).toContain('weaves patterns');
        expect(data.html).not.toContain('tracker.example');
        expect(data.attachments).toEqual([]);
    });

    test('a file over the ceiling is refused before its bytes are read', async () => {
        // The stored size is what the route admits on, so a small file claiming a large one still 413s.
        const bytes = Buffer.from(MESSAGE);
        const seed = await uploadEml('seed-for-eml-mount.eml', MESSAGE);
        const home = await getHome(ownerId);
        const { mount } = await home.drive.resolveFile(mountId, seed.id);
        const hugeId = await seedFile(mount, rootId, 'huge.eml', EML_MIME, EML_MAX_BYTES + 1, bytes);

        const res = await authedRequest(token, previewUrl(hugeId));
        expect(res.status).toBe(413);
    });

    test('a file that is not a message is refused outright', async () => {
        const file = new File(['ford prefect'], 'notes.txt', { type: 'text/plain' });
        const uploaded = await driveUpload(token, ownerId, mountId, rootId, file);

        const res = await authedRequest(token, previewUrl(uploaded.id));
        expect(res.status).toBe(400);
    });

    test('a file the parser refuses answers 422, never a crash', async () => {
        const boundary = 'too-many-parts';
        const garbage = [
            'Content-Type: multipart/mixed; boundary="too-many-parts"',
            '',
            `--${boundary}\r\n`.repeat(1001),
            `--${boundary}--`,
        ].join('\r\n');

        const uploaded = await uploadEml('garbage.eml', garbage);

        const res = await authedRequest(token, previewUrl(uploaded.id));
        expect(res.status).toBe(422);
    });

    test('a file the caller cannot read is not previewed', async () => {
        const uploaded = await uploadEml('private.eml', MESSAGE);
        const ctx = await getTestContext();

        const res = await authedRequest(ctx.bob.user.sessionToken, previewUrl(uploaded.id));
        expect(res.status).toBe(403);
    });
});

// An .ics previews as the events it holds, served as JSON the overlay renders (PREVIEWS.md). The parse
// is covered in ics-preview.test.ts; this pins what the route answers.
describe('ics preview route', () => {
    let token: string;
    let ownerId: string;
    const mountId = 'default';
    let rootId: string;

    const CALENDAR = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Eigen//Test//EN',
        'BEGIN:VEVENT',
        'UID:festival@eigen',
        'DTSTART;VALUE=DATE:20260920',
        'DTEND;VALUE=DATE:20260922',
        'SUMMARY:Harvest festival',
        'LOCATION:Market square',
        'ATTACH:https://tracker.example/agenda.pdf',
        'END:VEVENT',
        'END:VCALENDAR',
        '',
    ].join('\r\n');

    beforeAll(async () => {
        const ctx = await getTestContext();
        token = ctx.alice.user.sessionToken;
        ownerId = ctx.alice.user.id;
        const root = await driveGet(token, ownerId, mountId, 'root');
        rootId = root.id;
    });

    async function uploadIcs(name: string, content: string) {
        const file = new File([content], name, { type: ICS_MIME });
        return await driveUpload(token, ownerId, mountId, rootId, file);
    }

    const previewUrl = (pathId: string) => `/drive/${ownerId}/${mountId}/file/${pathId}/ics-preview`;

    test('serves the events a calendar holds, with bare dates for an all-day one', async () => {
        const uploaded = await uploadIcs('festival.ics', CALENDAR);

        const res = await authedRequest(token, previewUrl(uploaded.id));
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe('private, no-cache');
        const data = await res.json();
        expect(data.total).toBe(1);
        expect(data.dropped).toBe(0);
        expect(data.events[0]).toMatchObject({
            uid: 'festival@eigen',
            title: 'Harvest festival',
            location: 'Market square',
            // Date-shaped strings, not Dates: the route is read through the no-revival treaty.
            start: '2026-09-20',
            end: '2026-09-22',
            allDay: true,
        });
        // Nothing the file points at rides along, so the card fetches nothing.
        expect(JSON.stringify(data)).not.toContain('tracker.example');
    });

    test('a file over the ceiling is refused before its bytes are read', async () => {
        // The stored size is what the route admits on, so a small file claiming a large one still 413s.
        const bytes = Buffer.from(CALENDAR);
        const seed = await uploadIcs('seed-for-ics-mount.ics', CALENDAR);
        const home = await getHome(ownerId);
        const { mount } = await home.drive.resolveFile(mountId, seed.id);
        const hugeId = await seedFile(mount, rootId, 'huge.ics', ICS_MIME, ICS_MAX_BYTES + 1, bytes);

        const res = await authedRequest(token, previewUrl(hugeId));
        expect(res.status).toBe(413);
    });

    test('a file that is not a calendar is refused outright', async () => {
        const file = new File(['ford prefect'], 'notes.txt', { type: 'text/plain' });
        const uploaded = await driveUpload(token, ownerId, mountId, rootId, file);

        const res = await authedRequest(token, previewUrl(uploaded.id));
        expect(res.status).toBe(400);
    });

    test('a file the parser refuses answers 422, never a crash', async () => {
        const uploaded = await uploadIcs('garbage.ics', 'this is not iCalendar at all');

        const res = await authedRequest(token, previewUrl(uploaded.id));
        expect(res.status).toBe(422);
    });

    test('a file the caller cannot read is not previewed', async () => {
        const uploaded = await uploadIcs('private.ics', CALENDAR);
        const ctx = await getTestContext();

        const res = await authedRequest(ctx.bob.user.sessionToken, previewUrl(uploaded.id));
        expect(res.status).toBe(403);
    });
});

// The URL carries only updatedAt, so a payload or sanitizer fix reaches a browser that holds a body
// through the renderer's format tag in the ETag, never through a max-age.
describe('Drive preview routes revalidate against their format tag', () => {
    let token: string;
    let ownerId: string;
    const mountId = 'default';
    let rootId: string;

    beforeAll(async () => {
        const ctx = await getTestContext();
        token = ctx.alice.user.sessionToken;
        ownerId = ctx.alice.user.id;
        const root = await driveGet(token, ownerId, mountId, 'root');
        rootId = root.id;
    });

    const cases = [
        { route: 'text-preview', format: TEXT_FORMAT, name: 'etag.txt', mime: 'text/plain', body: 'hello' },
        {
            route: 'vcard-preview',
            format: VCARD_FORMAT,
            name: 'etag.vcf',
            mime: 'text/vcard',
            body: 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Jane Doe\r\nEND:VCARD\r\n',
        },
        {
            route: 'eml-preview',
            format: EML_FORMAT,
            name: 'etag.eml',
            mime: EML_MIME,
            body: 'From: ada@external.com\r\nSubject: Notes\r\n\r\nHello\r\n',
        },
        {
            route: 'ics-preview',
            format: ICS_FORMAT,
            name: 'etag.ics',
            mime: ICS_MIME,
            body: 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:a@eigen\r\nDTSTART;VALUE=DATE:20260920\r\nSUMMARY:Fair\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n',
        },
    ];

    for (const { route, format, name, mime, body } of cases) {
        test(`${route} answers 304 on its own ETag, and a body on the file's`, async () => {
            const uploaded = await driveUpload(token, ownerId, mountId, rootId, new File([body], name, { type: mime }));
            const url = `/drive/${ownerId}/${mountId}/file/${uploaded.id}/${route}`;

            const first = await authedRequest(token, url);
            expect(first.status).toBe(200);
            expect(first.headers.get('cache-control')).toBe('private, no-cache');
            const etag = first.headers.get('etag') ?? '';
            expect(etag).toEndWith(`-${format}"`);

            const revalidated = await authedRequest(token, url, { headers: { 'if-none-match': etag } });
            expect(revalidated.status).toBe(304);
            expect(revalidated.headers.get('etag')).toBe(etag);

            // The file's own ETag stands for a preview under another format tag: a bump answers the new body.
            const download = await authedRequest(token, `/drive/${ownerId}/${mountId}/file/${uploaded.id}/download`);
            const fileEtag = download.headers.get('etag') ?? '';
            expect(fileEtag).not.toBe('');
            const bumped = await authedRequest(token, url, { headers: { 'if-none-match': fileEtag } });
            expect(bumped.status).toBe(200);
        });
    }

    test('a failed generation carries no validator, so the next request generates again', async () => {
        const file = new File(['hello'], 'flaky.txt', { type: 'text/plain' });
        const uploaded = await driveUpload(token, ownerId, mountId, rootId, file);
        const url = `/drive/${ownerId}/${mountId}/file/${uploaded.id}/text-preview`;
        const { mount } = await (await getHome(ownerId)).drive.resolveFile(mountId, uploaded.id);
        const readFile = spyOn(mount, 'readFile').mockResolvedValueOnce(null);

        const failed = await authedRequest(token, url);
        readFile.mockRestore();
        expect(failed.status).toBe(404);
        expect(failed.headers.get('etag')).toBeNull();
        expect(failed.headers.get('cache-control')).toBeNull();

        // A browser revalidates with whatever validator it stored, so no validator means a plain request.
        const retried = await authedRequest(token, url);
        expect(retried.status).toBe(200);
        expect((await retried.json()).body).toContain('hello');
    });
});

// A board previews for whoever reads it, by name or by its link, and a card's cover is a thumbnail in its media folder.
describe('a board previews as its columns and cards', () => {
    const mountId = 'default';
    let memberToken: string;
    let ownerId: string;
    let boardId: string;
    let photoId: string;

    beforeAll(async () => {
        const ctx = await getTestContext();
        const token = ctx.alice.user.sessionToken;
        memberToken = ctx.charlie.user.sessionToken;
        ownerId = ctx.alice.user.id;
        const root = await driveGet(token, ownerId, mountId, 'root');
        const board = await drivePost(token, ownerId, mountId, `folder/${root.id}/create/stickies`, {
            fileName: `Preview Board ${crypto.randomUUID()}`,
        });
        boardId = board.id;

        const home = await getHome(ownerId);
        const { mount, path } = await home.drive.resolveFile(mountId, boardId);
        // As stored by an upload whose thumbnail was made; `plain.png` is one whose thumbnail failed.
        const pdfId = await seedDocumentMedia(mount, path, 'plan.pdf', TEST_PNG_BYTES, 'application/pdf');
        await seedDocumentMedia(mount, path, 'plain.png', TEST_PNG_BYTES);
        photoId = await seedDocumentMedia(mount, path, 'photo.png', TEST_PNG_BYTES);
        for (const id of [pdfId, photoId]) await mount.updatePath(id, { thumbnail: `${id}.webp` });

        const { doc } = await home.drive.getCollabDocument(mountId, boardId);
        doc.transact(() => {
            writeCardToDoc(doc, 'tasks', {
                id: 't1',
                title: 'Order paper',
                description: '<p>A4</p>',
                chatName: 'thread.eigenchat',
                attachments: ['plan.pdf', 'plain.png', 'photo.png'],
            });
            const column = new Y.Map<unknown>();
            column.set('title', 'To Do');
            column.set('taskIds', Y.Array.from(['t1']));
            doc.getMap<unknown>('columns').set('c1', column);
            doc.getArray<string>('columnOrder').push(['c1']);
        });
        const shared = await authedRequest(token, `/drive/${ownerId}/${mountId}/path/${boardId}/acl`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                visibility: 'link',
                add: [{ id: ctx.charlie.user.email, read: true, write: false }],
            }),
        });
        expect(shared.status).toBe(200);
    });

    test.each(['a member', 'a visitor with the link'])('for %s', async (who) => {
        const url = `/drive/${ownerId}/${mountId}/file/${boardId}/text-preview`;
        const res =
            who === 'a member'
                ? await authedRequest(memberToken, url)
                : await app.handle(new Request(`http://localhost${url}`));
        expect(res.status).toBe(200);
        const value = await res.json();
        expect(value.mode).toBe('eigenstickies');
        expect(value.body).toContain('To Do');
        expect(value.body).toContain('Order paper');
        expect(value.body).toContain('<p>A4</p>');
        // The PDF has a thumbnail and the plain image none, so neither is the cover.
        const covers = [...value.body.matchAll(/<img[^>]* src="([^"]*)"/g)].map(([, src]) => new URL(src).pathname);
        expect(covers).toHaveLength(1);
        expect(covers[0]).toEndWith(`/drive/${ownerId}/${mountId}/thumb/${photoId}.webp`);
    });
});

// A drawing previews as a compositor HTML body, not as an image: it rides the text-preview
// cache like every other eigen container, and the screen-preview route no longer answers for it.
describe('Vector previews are text previews', () => {
    const mountId = 'default';
    let token: string;
    let ownerId: string;
    let vectorPathId: string;
    let emptyVectorPathId: string;

    beforeAll(async () => {
        const ctx = await getTestContext();
        token = ctx.alice.user.sessionToken;
        ownerId = ctx.alice.user.id;
        const root = await driveGet(token, ownerId, mountId, 'root');

        const created = await drivePost(token, ownerId, mountId, `folder/${root.id}/create/vector`, {
            fileName: 'Preview Drawing',
        });
        const home = await getHome(ownerId);
        const collab = await home.drive.getCollabDocument(mountId, created.id);
        seedVectorDoc(collab.doc, buildGoldenVectorScene());
        const resolved = await home.drive.resolveFile(mountId, created.id);
        await seedDocumentMedia(resolved.mount, resolved.path, GOLDEN_MEDIA_NAME, TEST_PNG_BYTES);
        vectorPathId = created.id;

        const empty = await drivePost(token, ownerId, mountId, `folder/${root.id}/create/vector`, {
            fileName: 'Empty Preview Drawing',
        });
        emptyVectorPathId = empty.id;
    });

    test('the text-preview route serves a compositor body under the eigenvector mode', async () => {
        const res = await authedRequest(token, `/drive/${ownerId}/${mountId}/file/${vectorPathId}/text-preview`);
        expect(res.status).toBe(200);
        const value = await res.json();
        expect(value.mode).toBe('eigenvector');
        expect(value.body).toContain('<div class="canvas-page"');
    });

    // The drawing names its picture before the upload lands, and nothing writes to the drawing after it.
    test('a preview made while a picture uploads gives way to one with the picture', async () => {
        const { drive } = await getHome(ownerId);
        const root = await driveGet(token, ownerId, mountId, 'root');
        const drawing = await drivePost(token, ownerId, mountId, `folder/${root.id}/create/vector`, {
            fileName: 'Uploading Drawing',
        });
        const collab = await drive.getCollabDocument(mountId, drawing.id);
        seedVectorDoc(collab.doc, buildGoldenVectorScene());
        // The cache keys a preview by whole seconds.
        await drive.touchUpdatedAt(mountId, drawing.id, new Date(Date.now() - 60_000));
        const previewBody = async (): Promise<string> => {
            const res = await authedRequest(token, `/drive/${ownerId}/${mountId}/file/${drawing.id}/text-preview`);
            return (await res.json()).body;
        };
        expect(await previewBody()).not.toContain('<image');

        const contents = await drive.getFolderContents(mountId, drawing.id);
        const media = present(
            contents.find((path) => path.name === 'media'),
            'the media folder',
        );
        const picture = await driveUpload(
            token,
            ownerId,
            mountId,
            media.id,
            new File([TEST_PNG_BYTES], GOLDEN_MEDIA_NAME, { type: 'image/png' }),
        );

        await eventually(
            async () => (await previewBody()).includes(`/file/${picture.id}/preview`),
            'the picture',
            10_000,
        );
    });

    test('the screen-preview route no longer serves a drawing as an image', async () => {
        const res = await authedRequest(token, `/drive/${ownerId}/${mountId}/file/${vectorPathId}/preview`);
        expect(res.status).toBe(404);
    });

    test('an empty drawing previews as an empty page, not as a 404', async () => {
        // getOrCacheText caches only a non-empty body, so a bodyless empty drawing would keep
        // serving the preview it had before it was emptied.
        const res = await authedRequest(token, `/drive/${ownerId}/${mountId}/file/${emptyVectorPathId}/text-preview`);
        expect(res.status).toBe(200);
        const value = await res.json();
        expect(value.mode).toBe('eigenvector');
        expect(value.body).toContain('<div class="canvas-page"');
        expect(value.body).not.toContain('<svg');
    });
});
