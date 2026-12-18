import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Sharp } from 'sharp';
import sharp from 'sharp';
import type { DatabaseConfig, SchemaType } from '../../lib/core';
import { ManagedDatabase } from '../../lib/core';
import { MAX_DECOMPRESSED_BYTES } from '../../lib/core/zip';
import type { ExportMedia } from '../../lib/document/transform/protocol';
import { collectExportMedia } from '../../lib/export/media';
import { Mount } from '../../lib/mount/mount';
import * as previewCache from '../../lib/preview/preview-cache';
import { SVG_INLINE_MAX_BYTES } from '../../lib/preview/svg-media-inline';
import * as thumbnails from '../../lib/shared/thumbnails';
import { createTestMountConfig, seedFile } from '../mount-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';

const dir = join(import.meta.dir, `../../../../../data-test/test-export-media-${crypto.randomUUID()}`);

function createGetLocalDatabase(baseDir: string) {
    return async <S extends SchemaType>(
        config: DatabaseConfig<S>,
        relativePath: string,
    ): Promise<ManagedDatabase<S>> => {
        const db = new ManagedDatabase(config, join(baseDir, relativePath));
        await db.open(0);
        return db;
    };
}

// Fully transparent, so a JPEG's black would show in the first pixel.
const clear = () =>
    sharp({ create: { width: 64, height: 32, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0 } } });

// A gradient, so a lossy step would show in the pixels.
function gradient(width: number, height: number): Sharp {
    const pixels = Buffer.alloc(width * height * 3);
    for (let i = 0; i < width * height; i++) pixels.set([i % 256, (i * 7) % 256, (i * 13) % 256], i * 3);
    return sharp(pixels, { raw: { width, height, channels: 3 } });
}

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="150"><rect width="300" height="150" fill="#2563eb"/><text x="10" y="80">a&#160;b</text><image href="https://example.com/beacon.png"/></svg>`;

const PNG_SIGNATURE = '89504e47';
const JPEG_SIGNATURE = 'ffd8ff';

function signatureOf(data: ArrayBuffer): string {
    return Buffer.from(data).subarray(0, 4).toString('hex');
}

function find(media: ExportMedia[], name: string): ExportMedia {
    const item = media.find((candidate) => candidate.name === name);
    if (!item) throw new Error(`no ${name}`);
    return item;
}

describe('collectExportMedia', () => {
    let mount: Mount;
    let containerId: string;
    let sources: Map<string, Buffer>;

    beforeAll(async () => {
        mkdirSync(dir, { recursive: true });
        mount = await Mount.open(
            'test-owner-id',
            dir,
            createTestMountConfig('test-export-media'),
            createGetLocalDatabase(dir),
        );
        await mount.init();
        const root = await mount.getRootFolder();
        if (!root) throw new Error('no root folder');
        containerId = await mount.createFolder(root.id, 'doc.eigendoc');
        const mediaId = await mount.createFolder(containerId, 'media');
        const chart = await gradient(800, 500).png().toBuffer();
        sources = new Map([
            ['chart.png', chart],
            // A gradient under half alpha, which a JPEG would lose.
            ['overlay.png', await gradient(400, 250).ensureAlpha(0.5).png().toBuffer()],
            // An alpha channel opaque throughout, as a macOS screenshot carries one.
            ['screenshot.png', await gradient(400, 250).ensureAlpha(1).png().toBuffer()],
            ['wide.png', await gradient(3000, 1000).png().toBuffer()],
            ['still.gif', await gradient(60, 40).gif().toBuffer()],
            [
                'photo.jpg',
                await gradient(600, 400)
                    .jpeg()
                    .withExif({
                        IFD0: { Copyright: 'Eigen' },
                        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '52/1 5/1 0/1' },
                    })
                    .toBuffer(),
            ],
            ['lossless.webp', await gradient(320, 200).webp({ lossless: true }).toBuffer()],
            ['lossy.webp', await gradient(320, 200).webp({ quality: 80 }).toBuffer()],
            // VP8X: a lossy WebP whose EXIF takes the extended header, no alpha.
            [
                'tagged.webp',
                await gradient(320, 200)
                    .webp({ quality: 80 })
                    .withExif({ IFD0: { Copyright: 'Eigen' } })
                    .toBuffer(),
            ],
            // VP8X: a lossless WebP whose ICC profile and EXIF take the extended header, its VP8L chunk after them.
            [
                'tagged-lossless.webp',
                await gradient(320, 200)
                    .webp({ lossless: true })
                    .withIccProfile('p3')
                    .withExif({ IFD0: { Copyright: 'Eigen' } })
                    .toBuffer(),
            ],
            ['photo.avif', await gradient(320, 200).avif().toBuffer()],
            ['drawing.svg', Buffer.from(SVG)],
            // Past the inliner's cap, which binds only what it builds: nothing here is inlined.
            [
                'huge.svg',
                Buffer.from(
                    `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">${' '.repeat(SVG_INLINE_MAX_BYTES)}</svg>`,
                ),
            ],
            // HTML's &nbsp; in an SVG file: no XML reader draws it, and only the transform Worker's pass rewrites it.
            [
                'html.svg',
                Buffer.from(
                    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><text>a&nbsp;b</text></svg>',
                ),
            ],
            // VP8X: a lossy WebP with alpha.
            ['clear.webp', await clear().webp({ quality: 80 }).toBuffer()],
            ['clear.tiff', await clear().tiff({ compression: 'lzw' }).toBuffer()],
            // A PNG whose stored type says JPEG.
            ['clear.jpg', await clear().png().toBuffer()],
            ['broken.png', Buffer.from('not a png')],
            // A PDF wearing an Illustrator name, which the thumbnail Worker would read through exiftool.
            ['art.ai', await gradient(40, 40).png().toBuffer()],
            // A real video, from which the thumbnail Worker would take a frame.
            [
                'clip.mp4',
                Buffer.from(await Bun.file(join(import.meta.dir, '../fixtures/tiny-video.mp4')).arrayBuffer()),
            ],
        ]);
        const mimes: Record<string, string> = {
            png: 'image/png',
            gif: 'image/gif',
            jpg: 'image/jpeg',
            webp: 'image/webp',
            avif: 'image/avif',
            tiff: 'image/tiff',
            svg: 'image/svg+xml',
            mp4: 'video/mp4',
            ai: 'application/pdf',
        };
        for (const [name, bytes] of sources) {
            const mime = mimes[name.split('.').pop() ?? ''] ?? '';
            await seedFile(mount, mediaId, name, mime, bytes.length, bytes);
        }
        // A source whose row says it is past the cap, its stored bytes a small PNG: the size is all the prep reads.
        await seedFile(mount, mediaId, 'huge.png', 'image/png', MAX_DECOMPRESSED_BYTES + 1, chart);
    });

    afterAll(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    // Every file, as a document naming them all asks for. A docx, a pptx, an xlsx and the PDF take the same.
    async function collect(
        format: 'docx' | 'pdf-html' | 'html' = 'docx',
        signal = new AbortController().signal,
    ): Promise<ExportMedia[]> {
        const container = await mount.getPath(containerId);
        if (!container) throw new Error('no container');
        return collectExportMedia(mount, container, format, [...sources.keys(), 'huge.png'], signal);
    }

    // An export re-encodes every image from its source on the thumbnail semaphore every upload and preview shares.
    test('an export prepares one media item at a time', async () => {
        const encode = thumbnails.generateImagePreview;
        let active = 0;
        let peak = 0;
        const spy = spyOn(thumbnails, 'generateImagePreview').mockImplementation(async (...args) => {
            peak = Math.max(peak, ++active);
            try {
                return await encode(...args);
            } finally {
                active--;
            }
        });
        try {
            await collect();
        } finally {
            spy.mockRestore();
        }
        expect(peak).toBe(1);
    });

    // An SVG's siblings inline into it, so what it sends can outgrow its file: the prepared bytes are the cap too. A
    // zeroed buffer of its own is sent as it is, so the test commits no memory for it.
    test('SVGs whose prepared bytes pass MAX_DECOMPRESSED_BYTES in all are a 413', async () => {
        const inlined = Buffer.alloc(MAX_DECOMPRESSED_BYTES / 2 + 1);
        const preview = spyOn(previewCache, 'getScreenPreview').mockResolvedValue({
            type: 'image',
            contentType: 'image/svg+xml',
            data: inlined,
        });
        const container = await mount.getPath(containerId);
        if (!container) throw new Error('no container');
        let failure: unknown;
        try {
            failure = await rejectionOf(
                collectExportMedia(
                    mount,
                    container,
                    'docx',
                    ['drawing.svg', 'html.svg', 'chart.png'],
                    new AbortController().signal,
                ),
            );
            expect(preview).toHaveBeenCalledTimes(2);
        } finally {
            preview.mockRestore();
        }
        expect(failure).toMatchObject({ status: 413 });
    });

    test('an export queues no more media once its job ends', async () => {
        const controller = new AbortController();
        const spy = spyOn(thumbnails, 'generateImagePreview').mockImplementation(async () => {
            controller.abort();
            return null;
        });
        let calls = 0;
        try {
            await collect('docx', controller.signal);
            calls = spy.mock.calls.length;
        } finally {
            spy.mockRestore();
        }
        expect(calls).toBe(1);
    });

    // One export of every file per format, for the tests that only read it: its media, and the quality each source was
    // encoded at, by file name, off the calls to the thumbnail Worker.
    type Collected = { media: ExportMedia[]; quality: Map<string, unknown> };
    const collections = new Map<string, Promise<Collected>>();
    function collected(format: 'docx' | 'pdf-html' | 'html' = 'docx'): Promise<Collected> {
        const kept = collections.get(format) ?? collectWithQuality(format);
        collections.set(format, kept);
        return kept;
    }

    async function collectWithQuality(format: 'docx' | 'pdf-html' | 'html'): Promise<Collected> {
        const spy = spyOn(thumbnails, 'generateImagePreview');
        try {
            const media = await collect(format);
            const quality = new Map(spy.mock.calls.map(([, , fileName, , , options]) => [fileName, options?.quality]));
            return { media, quality };
        } finally {
            spy.mockRestore();
        }
    }

    test.each(['docx', 'pdf-html'] as const)(
        '%s takes a JPEG at 90 of an opaque lossless source and at 80 of a photo, with the size sent',
        async (format) => {
            const { media, quality } = await collected(format);
            const kinds = (name: string) => {
                const { contentType, data, width, height } = find(media, name);
                const signature = signatureOf(data).slice(0, contentType === 'image/png' ? 8 : 6);
                return [contentType, signature, quality.get(name), width, height];
            };
            expect(kinds('chart.png')).toEqual(['image/jpeg', JPEG_SIGNATURE, 90, 800, 500]);
            expect(kinds('screenshot.png')).toEqual(['image/jpeg', JPEG_SIGNATURE, 90, 400, 250]);
            expect(kinds('lossless.webp')).toEqual(['image/jpeg', JPEG_SIGNATURE, 90, 320, 200]);
            expect(kinds('tagged-lossless.webp')).toEqual(['image/jpeg', JPEG_SIGNATURE, 90, 320, 200]);
            expect(kinds('photo.jpg')).toEqual(['image/jpeg', JPEG_SIGNATURE, 80, 600, 400]);
            expect(kinds('lossy.webp')).toEqual(['image/jpeg', JPEG_SIGNATURE, 80, 320, 200]);
            expect(kinds('tagged.webp')).toEqual(['image/jpeg', JPEG_SIGNATURE, 80, 320, 200]);
            expect(kinds('photo.avif')).toEqual(['image/jpeg', JPEG_SIGNATURE, 80, 320, 200]);
            expect(kinds('still.gif')).toEqual(['image/jpeg', JPEG_SIGNATURE, 90, 60, 40]);
        },
    );

    test('the WebP sources are what the format rule reads: VP8L lossless, VP8 lossy, VP8X with ICC, EXIF or alpha', () => {
        const chunk = (name: string) => sources.get(name)?.toString('latin1', 12, 16);
        expect(['lossless.webp', 'lossy.webp', 'tagged.webp', 'tagged-lossless.webp', 'clear.webp'].map(chunk)).toEqual(
            ['VP8L', 'VP8 ', 'VP8X', 'VP8X', 'VP8X'],
        );
        const tagged = sources.get('tagged-lossless.webp')?.toString('latin1') ?? '';
        expect(tagged.indexOf('ICCP')).toBeLessThan(tagged.indexOf('VP8L'));
    });

    test('a transparent image stays a transparent PNG, whatever its type or stored MIME says', async () => {
        const { media } = await collected();
        for (const name of ['clear.webp', 'clear.tiff', 'clear.jpg']) {
            const { contentType, data, width, height } = find(media, name);
            const alpha = (await sharp(Buffer.from(data)).ensureAlpha().raw().toBuffer())[3];
            expect([name, contentType, signatureOf(data), width, height, alpha]).toEqual([
                name,
                'image/png',
                PNG_SIGNATURE,
                64,
                32,
                0,
            ]);
        }
    });

    test('a source with alpha is a PNG of it, pixel for pixel, never the lossy preview', async () => {
        const overlay = find((await collected()).media, 'overlay.png');
        const raw = (bytes: Buffer) => sharp(bytes).raw().toBuffer();
        const source = sources.get('overlay.png');
        if (!source) throw new Error('no source');
        expect(overlay.contentType).toBe('image/png');
        expect((await raw(Buffer.from(overlay.data))).equals(await raw(source))).toBe(true);
    });

    test('a source past 2560 px shrinks to it, its ratio kept, and reports the size it was sent at', async () => {
        const wide = find((await collected()).media, 'wide.png');
        const { width, height } = await sharp(Buffer.from(wide.data)).metadata();
        expect([width, height]).toEqual([2560, 853]);
        expect([wide.width, wide.height]).toEqual([2560, 853]);
    });

    // The source is read whole, so one past the cap is left out unread, and the document counts it as dropped.
    test.each(['docx', 'pdf-html'] as const)(
        '%s leaves out a source past MAX_DECOMPRESSED_BYTES and sends the rest',
        async (format) => {
            const names = (await collected(format)).media.map((item) => item.name);
            expect(names).not.toContain('huge.png');
            expect(names).toContain('chart.png');
        },
    );

    test("a photo's EXIF, its GPS included, does not reach the export", async () => {
        const source = sources.get('photo.jpg');
        if (!source) throw new Error('no source');
        expect((await sharp(source).metadata()).exif?.includes('Eigen')).toBe(true);
        const photo = find((await collected()).media, 'photo.jpg');
        expect((await sharp(Buffer.from(photo.data)).metadata()).exif).toBeUndefined();
        expect(Buffer.from(photo.data).includes('Eigen')).toBe(false);
    });

    test('an SVG is its own bytes, which the transform Worker sanitizes and draws its PNG from', async () => {
        const { media } = await collected();
        const svg = find(media, 'drawing.svg');
        expect([svg.contentType, svg.width, svg.height]).toEqual(['image/svg+xml', undefined, undefined]);
        expect(Buffer.from(svg.data).toString('utf8')).toBe(SVG);
        expect(find(media, 'html.svg').contentType).toBe('image/svg+xml');
    });

    test('media no reader can draw is dropped', async () => {
        const names = (await collected()).media.map((item) => item.name);
        expect(names).not.toContain('broken.png');
        expect(names).not.toContain('clip.mp4');
    });

    // The export deadline, sharp's pixel limit and the fallback's timeout bound the work.
    test('an export hands an SVG past SVG_INLINE_MAX_BYTES to the Worker', async () => {
        expect(find((await collected()).media, 'huge.svg').contentType).toBe('image/svg+xml');
    });

    test("an export shows only what the viewer shows as an image: a PDF's media stays out, whatever its name", async () => {
        const names = (await collected()).media.map((item) => item.name);
        expect(names).not.toContain('art.ai');
    });

    // The browser that opens the download draws a WebP, and an animated GIF's preview still moves.
    test('the HTML download keeps the screen preview: WebP rasters, the SVG as its own bytes, no size', async () => {
        const { media } = await collected('html');
        const rasters = media.filter((item) => item.contentType !== 'image/svg+xml');
        expect(rasters.map((item) => item.name)).toContain('photo.jpg');
        for (const item of rasters) expect([item.name, item.contentType]).toEqual([item.name, 'image/webp']);
        for (const item of media) expect([item.width, item.height]).toEqual([undefined, undefined]);
        expect(Buffer.from(find(media, 'drawing.svg').data).toString('utf8')).toBe(SVG);
    });
});
