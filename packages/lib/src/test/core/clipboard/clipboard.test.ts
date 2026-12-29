import { describe, expect, mock, spyOn, test } from 'bun:test';
import { toast } from 'sonner';
import { FLAT_CHART_LOOK } from '../../../charts';
import { MAX_CHART_SPEC_BYTES } from '../../../charts/limits';
import { sampleChartSpec } from '../../../charts/preset';
import { newChartSpecParts, readChartSpec } from '../../../charts/spec';
import {
    buildChartClipboardItem,
    clipboardTextItemHasContent,
    copyToClipboard,
    EIGEN_CLIPBOARD_RENDER_ATTR,
    embedClipboardSvgMetadata,
    extractClipboardSvgMetadata,
    hasRichHtmlBeyondMarker,
    inlineClipboardSvgMedia,
    materializeClipboardSvg,
    needsReUpload,
    pasteFromClipboard,
    readClipboardBox,
    readEigenClipboard,
    readSvgClipboardWithItems,
    reUploadImage,
    svgToImageDataUri,
    svgToImageFile,
    writeEigenClipboardAsync,
} from '../../../core/clipboard/clipboard';
import { hotkeyLabel } from '../../../core/hotkey-label';
import type {
    EigenClipboardData,
    EigenClipboardImageItem,
    EigenClipboardItem,
    EigenClipboardTextItem,
} from '../../../types/clipboard';
import type { DrivePath } from '../../../types/drive';
import { newMediaName } from '../../../validation';
import { serializeFill } from '../../../vector/fill';
import { eigenMediaHref, listEigenMediaRefs } from '../../../vector/media-refs';
import { installHappyDom } from '../../happy-dom';

// Mirrors the parser's nesting limit.
const MAX_CHART_SPEC_DEPTH = 32;

// hasRichHtmlBeyondMarker parses text/html with DOMParser.
installHappyDom();

const EIGEN_MIME = 'application/eigen-clipboard';

function stubClipboard(map: Record<string, string>): DataTransfer {
    const data = new DataTransfer();
    for (const [type, value] of Object.entries(map)) data.setData(type, value);
    return data;
}

const sampleData = (): EigenClipboardData => ({
    version: 1,
    items: [
        { type: 'text', text: 'hello', width: 40, height: 12 },
        {
            type: 'image',
            mediaName: 'a.png',
            sourcePathId: 'p1',
            sourceParentId: 'm1',
            sourceOwnerId: 'o1',
            sourceMountId: 'mt1',
            width: 100,
            height: 80,
        },
    ],
});

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>';

describe('embedClipboardSvgMetadata / extractClipboardSvgMetadata', () => {
    test('round-trips the element JSON through the <metadata> block', () => {
        const data = sampleData();
        const embedded = embedClipboardSvgMetadata(SVG, data);
        expect(embedded.startsWith('<svg')).toBe(true);
        expect(embedded).toContain('<metadata');
        // The drawing body survives untouched.
        expect(embedded).toContain('<rect width="10" height="10"/>');

        const extracted = extractClipboardSvgMetadata(embedded);
        expect(extracted).toEqual({ version: 1, items: data.items, svg: undefined });
    });

    test('embeds items only — never the svg field itself (no nesting)', () => {
        const data: EigenClipboardData = { ...sampleData(), svg: SVG };
        const extracted = extractClipboardSvgMetadata(embedClipboardSvgMetadata(SVG, data));
        expect(extracted?.svg).toBeUndefined();
        expect(extracted?.items).toEqual(data.items);
    });

    test('returns null for an SVG with no eigen metadata', () => {
        expect(extractClipboardSvgMetadata(SVG)).toBeNull();
    });

    test('drops items with non-finite dims on extract (forgeable wire)', () => {
        const forged = embedClipboardSvgMetadata(SVG, {
            version: 1,
            items: [{ type: 'text', text: 'x', width: Number.NaN, height: 5 }],
        });
        expect(extractClipboardSvgMetadata(forged)?.items).toEqual([]);
    });
});

describe('needsReUpload', () => {
    test('re-uploads from another folder, keeps a same-folder name', () => {
        expect(needsReUpload('m1', 'm2')).toBe(true);
        expect(needsReUpload('m1', 'm1')).toBe(false);
    });

    test('re-uploads an item with no source folder, whose name resolves nowhere', () => {
        expect(needsReUpload(null, 'm1')).toBe(true);
        expect(needsReUpload(undefined, 'm1')).toBe(true);
    });

    test('has nothing to upload into without a media folder', () => {
        expect(needsReUpload('m1', null)).toBe(false);
    });
});

describe('svgToImageFile', () => {
    test('wraps the string as an image/svg+xml File', async () => {
        const file = svgToImageFile(SVG);
        expect(file.type).toBe('image/svg+xml');
        expect(file.name).toBe('drawing.svg');
        expect(await file.text()).toBe(SVG);
    });
});

// A full, valid DrivePath for an uploaded media file — no casts, only the fields matter that
// reUploadImage reads (`name`, `id`), the rest are honest defaults.
function makeDrivePath(over: Partial<DrivePath> & Pick<DrivePath, 'id' | 'name'>): DrivePath {
    return {
        mountId: 'mt-target',
        type: 'file',
        parentId: 'media-target',
        ownerId: 'o-target',
        mimeType: 'image/png',
        size: 1,
        hash: null,
        thumbnail: null,
        acl: null,
        visibility: 'private',
        visibilityExpiresAt: null,
        sharingRestricted: false,
        details: null,
        trashedAt: null,
        createdAt: new Date(0),
        updatedAt: new Date(0),
        ...over,
    };
}

function imageItem(
    over: Partial<EigenClipboardImageItem> & Pick<EigenClipboardImageItem, 'mediaName'>,
): EigenClipboardImageItem {
    return {
        type: 'image',
        sourcePathId: `path-${over.mediaName}`,
        sourceParentId: 'media-source',
        sourceOwnerId: 'o-source',
        sourceMountId: 'mt-source',
        width: 100,
        height: 80,
        ...over,
    };
}

const svgWith = (...names: string[]): string => {
    const images = names.map((n) => `<image href="${eigenMediaHref(n)}" width="10" height="10"/>`).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">${images}</svg>`;
};

// A fetch stub for reUploadImage's credentialed download leg — every ref resolves to a tiny blob, unless the test
// answers per URL. `preconnect` is carried over from the real fetch so the stub satisfies Bun's `typeof fetch`.
function stubFetch(answer = (_url: string) => new Response(new Blob(['x'], { type: 'image/png' }))): void {
    const impl = async (url: string | URL | Request) => answer(String(url));
    globalThis.fetch = Object.assign(impl, { preconnect: globalThis.fetch.preconnect });
}

describe('reUploadImage', () => {
    const drawing = svgWith('a.png');
    const inlined = '<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/png;base64,AAAA"/></svg>';
    const svgResponse = (svg: string) => new Response(svg, { headers: { 'Content-Type': 'image/svg+xml' } });

    // Copies a stored file on. Its download answers `stored` and its preview answers `preview`.
    async function copyOn(stored: string, preview: Response) {
        const asked: string[] = [];
        stubFetch((url) => {
            const route = url.slice(url.lastIndexOf('/') + 1);
            asked.push(route);
            return route === 'preview' ? preview : svgResponse(stored);
        });
        const uploads: File[] = [];
        const result = await reUploadImage(
            imageItem({ mediaName: 'drawing.svg' }),
            'media-target',
            async ({ file }) => {
                uploads.push(file);
                return makeDrivePath({ id: 'new1', name: file.name });
            },
        );
        return { asked, result, uploaded: await Promise.all(uploads.map((file) => file.text())), uploads };
    }

    test('a drawing that names pictures beside it is copied with the pictures built in', async () => {
        const { result, uploaded, uploads } = await copyOn(drawing, svgResponse(inlined));
        expect(uploaded).toEqual([inlined]);
        expect(uploads.map(({ name, type }) => [name, type])).toEqual([['drawing.svg', 'image/svg+xml']]);
        expect(result).toMatchObject({ name: 'drawing.svg', id: 'new1' });
    });

    test('an SVG that names no pictures is copied as stored, and its preview is not asked for', async () => {
        const { asked, uploaded } = await copyOn(SVG, svgResponse(inlined));
        expect(uploaded).toEqual([SVG]);
        expect(asked).toEqual(['download']);
    });

    test('a drawing whose preview fails is not copied without its pictures, and a toast says so', async () => {
        const logged = spyOn(console, 'error').mockImplementation(() => {});
        const toastError = spyOn(toast, 'error');
        try {
            const { result, uploaded } = await copyOn(drawing, new Response('', { status: 503 }));
            expect(result).toBeNull();
            expect(uploaded).toEqual([]);
            expect(toastError.mock.calls).toEqual([['Could not load the pasted image']]);
        } finally {
            toastError.mockRestore();
            logged.mockRestore();
        }
    });
});

describe('materializeClipboardSvg', () => {
    test('rewrites a re-uploaded ref to its final (collision-renamed) name', async () => {
        stubFetch();
        const svg = svgWith('a.png');
        const items: EigenClipboardItem[] = [imageItem({ mediaName: 'a.png' })];
        const upload = mock(async () => makeDrivePath({ id: 'new1', name: 'a (1).png' }));

        const file = await materializeClipboardSvg(svg, items, 'media-target', upload);
        const out = await file.text();

        expect(upload).toHaveBeenCalledTimes(1);
        expect(out).toContain(eigenMediaHref('a (1).png'));
        expect(out).not.toContain(eigenMediaHref('a.png'));
        expect(file.type).toBe('image/svg+xml');
    });

    test('same-folder paste keeps the name and never re-uploads', async () => {
        stubFetch();
        const svg = svgWith('a.png');
        const items: EigenClipboardItem[] = [imageItem({ mediaName: 'a.png', sourceParentId: 'media-target' })];
        const upload = mock(async () => makeDrivePath({ id: 'x', name: 'x.png' }));

        const out = await (await materializeClipboardSvg(svg, items, 'media-target', upload)).text();

        expect(upload).not.toHaveBeenCalled();
        expect(out).toBe(svg);
    });

    test('strips the href when the re-upload fails', async () => {
        stubFetch();
        const svg = svgWith('a.png');
        const items: EigenClipboardItem[] = [imageItem({ mediaName: 'a.png' })];
        const upload = mock(async () => null);

        const out = await (await materializeClipboardSvg(svg, items, 'media-target', upload)).text();

        expect(out).not.toContain('eigen-media:');
        expect(out).toContain('<image ');
    });

    test('strips a ref that has no matching typed item (forged/dropped)', async () => {
        stubFetch();
        const svg = svgWith('ghost.png');
        const upload = mock(async () => makeDrivePath({ id: 'x', name: 'x.png' }));

        const out = await (await materializeClipboardSvg(svg, [], 'media-target', upload)).text();

        expect(upload).not.toHaveBeenCalled();
        expect(out).not.toContain('eigen-media:');
    });

    test('passes a no-image svg through untouched, no uploads', async () => {
        stubFetch();
        const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>';
        const upload = mock(async () => makeDrivePath({ id: 'x', name: 'x.png' }));

        const out = await (await materializeClipboardSvg(svg, [], 'media-target', upload)).text();

        expect(upload).not.toHaveBeenCalled();
        expect(out).toBe(svg);
    });

    test('round-trips a name with an apostrophe through a collision rename', async () => {
        stubFetch();
        const svg = svgWith("Bob's chart.png");
        const items: EigenClipboardItem[] = [imageItem({ mediaName: "Bob's chart.png" })];
        const upload = mock(async () => makeDrivePath({ id: 'n', name: "Bob's chart (1).png" }));

        const out = await (await materializeClipboardSvg(svg, items, 'media-target', upload)).text();

        expect(out).toContain(eigenMediaHref("Bob's chart (1).png"));
        expect(out).not.toContain(eigenMediaHref("Bob's chart.png"));
    });

    test('leaves a traversal-name ref alone (the media-ref scan rejects it)', async () => {
        stubFetch();
        // eigen-media:a%2Fb.png decodes to "a/b.png" — rejected as an unsafe name, so
        // listEigenMediaRefs never surfaces it: no fetch, no upload, token untouched.
        const forged = 'eigen-media:a%2Fb.png';
        const svg = `<svg xmlns="http://www.w3.org/2000/svg"><image href="${forged}"/></svg>`;
        const upload = mock(async () => makeDrivePath({ id: 'x', name: 'x.png' }));

        const out = await (await materializeClipboardSvg(svg, [], 'media-target', upload)).text();

        expect(upload).not.toHaveBeenCalled();
        expect(out).toBe(svg);
    });

    test('handles a mix: one re-upload rename, one failure strip', async () => {
        stubFetch();
        const svg = svgWith('a.png', 'b.png');
        const items: EigenClipboardItem[] = [imageItem({ mediaName: 'a.png' }), imageItem({ mediaName: 'b.png' })];
        const upload = mock(async (args: { parentId: string; file: File }) =>
            args.file.name === 'a.png' ? makeDrivePath({ id: 'na', name: 'a (1).png' }) : null,
        );

        const out = await (await materializeClipboardSvg(svg, items, 'media-target', upload)).text();

        expect(out).toContain(eigenMediaHref('a (1).png'));
        expect(out).not.toContain(eigenMediaHref('b.png'));
    });

    // The server numbers a taken name after its mark, and a download then keeps the mark.
    test("a marked picture is uploaded under the person's own name, also when a picture of that name failed", async () => {
        const marked = newMediaName('a.png');
        const items = [imageItem({ mediaName: marked }), imageItem({ mediaName: 'a.png', sourcePathId: 'gone' })];
        stubFetch((url) => new Response(new Blob(['x']), { status: url.includes('gone') ? 404 : 200 }));
        const logged = spyOn(console, 'error').mockImplementation(() => {});
        const upload = mock(async ({ file }: { file: File }) => makeDrivePath({ id: 'na', name: file.name }));

        const file = await materializeClipboardSvg(svgWith(marked, 'a.png'), items, 'media-target', upload);
        logged.mockRestore();

        expect(upload.mock.calls.map(([{ file }]) => file.name)).toEqual(['a.png']);
        expect(listEigenMediaRefs(await file.text())).toEqual(['a.png']);
        expect((await file.text()).split(eigenMediaHref('a.png'))).toHaveLength(2);
    });
});

describe('inlineClipboardSvgMedia', () => {
    test('rewrites every eigen-media ref to a base64 data URI, svg otherwise intact', async () => {
        const svg = svgWith('a.png');
        const fetcher = mock(async (_name: string) => new Blob(['AAA'], { type: 'image/png' }));
        const out = await inlineClipboardSvgMedia(svg, fetcher);
        expect(out).not.toBeNull();
        expect(out).not.toContain('eigen-media:');
        expect(out).toContain('href="data:image/png;base64,');
        // The drawing wrapper around the <image> is untouched.
        expect(out?.startsWith('<svg')).toBe(true);
        expect(out).toContain('width="10"');
        expect(fetcher).toHaveBeenCalledTimes(1);
    });

    test('strips the ref of an image whose fetch returns null, inlines the rest', async () => {
        const svg = svgWith('a.png', 'b.png');
        const fetcher = mock(async (name: string) =>
            name === 'b.png' ? null : new Blob(['AAA'], { type: 'image/png' }),
        );
        const out = await inlineClipboardSvgMedia(svg, fetcher);
        expect(out).toContain('href="data:image/png;base64,'); // a.png inlined
        expect(out).not.toContain(eigenMediaHref('b.png')); // b.png stripped
        expect(out).not.toContain('eigen-media:');
        expect(out).toContain('<image '); // the stripped element survives, just href-less
    });

    test('returns null when the inlined payload exceeds the soft cap', async () => {
        const svg = svgWith('big.png');
        const big = new Uint8Array(4 * 1024 * 1024); // 4MB raw → ~5.5MB base64 > 4MB cap
        const fetcher = mock(async () => new Blob([big], { type: 'image/png' }));
        expect(await inlineClipboardSvgMedia(svg, fetcher)).toBeNull();
    });

    test('returns a ref-free svg unchanged and never fetches', async () => {
        const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>';
        const fetcher = mock(async () => new Blob(['x'], { type: 'image/png' }));
        expect(await inlineClipboardSvgMedia(svg, fetcher)).toBe(svg);
        expect(fetcher).not.toHaveBeenCalled();
    });
});

describe('svgToImageDataUri', () => {
    test('encodes a (UTF-8) svg as a base64 image/svg+xml data URI', async () => {
        const svg = '<svg xmlns="http://www.w3.org/2000/svg">café ✓</svg>';
        const uri = await svgToImageDataUri(svg);
        const prefix = 'data:image/svg+xml;base64,';
        expect(uri.startsWith(prefix)).toBe(true);
        const bytes = Uint8Array.from(atob(uri.slice(prefix.length)), (c) => c.charCodeAt(0));
        expect(new TextDecoder().decode(bytes)).toBe(svg);
    });
});

describe('readSvgClipboardWithItems', () => {
    test('hands back the eigen payload svg together with its typed items', () => {
        const items: EigenClipboardItem[] = [imageItem({ mediaName: 'a.png' })];
        const data = { version: 1 as const, items, svg: SVG };
        const result = readSvgClipboardWithItems(stubClipboard({ [EIGEN_MIME]: JSON.stringify(data) }));
        expect(result?.svg).toBe(SVG);
        expect(result?.items).toEqual(items);
    });

    test('a foreign SVG on text/plain has an empty item list', () => {
        const result = readSvgClipboardWithItems(stubClipboard({ 'text/plain': SVG }));
        expect(result?.svg).toBe(SVG);
        expect(result?.items).toEqual([]);
    });

    test('returns null when there is no SVG to paste', () => {
        expect(readSvgClipboardWithItems(stubClipboard({ 'text/plain': 'just text' }))).toBeNull();
    });
});

describe('hasRichHtmlBeyondMarker', () => {
    const marker = '<span data-eigen-clipboard="x"></span>';
    const IMG_SRC = 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=';

    test('marker + our render-marked <img> → false (the vector foreign-render img is ignored)', () => {
        const html = `${marker}<img ${EIGEN_CLIPBOARD_RENDER_ATTR}="" src="${IMG_SRC}">`;
        expect(hasRichHtmlBeyondMarker(stubClipboard({ 'text/html': html }))).toBe(false);
    });

    test('marker + a foreign unmarked <img> → true (real rich html, unchanged)', () => {
        const html = `${marker}<img src="${IMG_SRC}">`;
        expect(hasRichHtmlBeyondMarker(stubClipboard({ 'text/html': html }))).toBe(true);
    });

    test('marker only → false', () => {
        expect(hasRichHtmlBeyondMarker(stubClipboard({ 'text/html': marker }))).toBe(false);
    });
});

describe('writeEigenClipboardAsync', () => {
    // biome-ignore lint/suspicious/noExplicitAny: test-only globalThis injection
    const gg = globalThis as any;

    test('a rejecting html promise still resolves the write with a marker-only text/html', async () => {
        const captured: { items?: Record<string, Blob | Promise<Blob>> } = {};
        gg.ClipboardItem = class {
            public constructor(public items: Record<string, Blob | Promise<Blob>>) {}
        };
        const origNavigator = gg.navigator;
        gg.navigator = {
            clipboard: {
                // biome-ignore lint/suspicious/noExplicitAny: minimal ClipboardItem stub
                write: async (list: any[]) => {
                    captured.items = list[0].items;
                },
            },
        };
        try {
            const data: EigenClipboardData = {
                version: 1,
                items: [{ type: 'text', text: 'x', width: 1, height: 1 }],
            };
            // The svg inliner's fetch rejecting must NOT abort the whole write.
            await writeEigenClipboardAsync(data, 'plain fallback', Promise.reject(new Error('inliner failed')));

            const htmlBlob = await captured.items?.['text/html'];
            const html = await htmlBlob?.text();
            // Marker survives even though the html promise rejected...
            expect(html).toContain('data-eigen-clipboard=');
            // ...and it degraded to marker-only (no appended html body).
            expect(html?.endsWith('</span>')).toBe(true);
            // ...and the text/plain fallback is still on the clipboard.
            expect(captured.items?.['text/plain']).toBeDefined();
        } finally {
            gg.navigator = origNavigator;
        }
    });
});

describe('copyToClipboard', () => {
    test('a refused write toasts why, and no success', async () => {
        const success = spyOn(toast, 'success');
        const error = spyOn(toast, 'error');
        const write = spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('Document is not focused.'));
        try {
            await copyToClipboard('https://example.org', 'Link copied to clipboard');
            expect(success).not.toHaveBeenCalled();
            expect(error).toHaveBeenCalledWith('Document is not focused.');
        } finally {
            write.mockRestore();
            success.mockRestore();
            error.mockRestore();
        }
    });
});

describe('readEigenClipboard — the forged-wire seam', () => {
    // Any web page can write this MIME. Every consumer reads the typed fields with no fallbacks and
    // does so INSIDE a paste handler that has already called preventDefault, so an item that survives
    // validation and then throws doesn't just fail — it eats the user's paste with no error anywhere.
    const raw = (payload: unknown): DataTransfer => stubClipboard({ [EIGEN_MIME]: JSON.stringify(payload) });

    test('a text item with no `text` is dropped, and never reaches the consumer that would throw', () => {
        const cd = raw({ version: 1, items: [{ type: 'text', width: 10, height: 10 }] });
        const data = readEigenClipboard(cd);
        expect(data?.items).toEqual([]);
        // The pre-fix crash: the item passed the geometry-only filter and `item.text.trim()` threw.
        for (const item of data?.items ?? []) {
            if (item.type === 'text') expect(() => clipboardTextItemHasContent(item)).not.toThrow();
        }
    });

    test('an unknown item type is dropped', () => {
        const cd = raw({ version: 1, items: [{ type: 'script', width: 10, height: 10 }] });
        expect(readEigenClipboard(cd)?.items).toEqual([]);
    });

    test('an image item missing its source identifiers is dropped', () => {
        const cd = raw({
            version: 1,
            items: [{ type: 'image', mediaName: 'a.png', width: 10, height: 10 }],
        });
        expect(readEigenClipboard(cd)?.items).toEqual([]);
    });

    test('an elements item whose `elements` is not an array is dropped', () => {
        const cd = raw({
            version: 1,
            items: [{ type: 'elements', elements: 'x', sourceFrameId: '', width: 1, height: 1 }],
        });
        expect(readEigenClipboard(cd)?.items).toEqual([]);
    });

    test('a non-finite angle is dropped rather than written onto a document', () => {
        const cd = raw({ version: 1, items: [{ type: 'text', text: 'hi', width: 10, height: 10, angle: null }] });
        expect(readEigenClipboard(cd)?.items).toEqual([]);
    });

    test('a cropped, mirrored image item keeps its crop and flips', () => {
        const item = imageItem({ mediaName: 'a.png', crop: '0.1 0 0.25 0', flipH: true, flipV: false });
        expect(readEigenClipboard(raw({ version: 1, items: [item] }))?.items).toEqual([item]);
    });

    test.each([
        ['a crop that leaves nothing', { crop: '0.5 0 0.5 0' }],
        ['a crop that is no text', { crop: [0.1, 0, 0, 0] }],
        ['a flip that is no boolean', { flipH: 1 }],
    ])('an image item with %s is dropped', (_, over) => {
        const item = { ...imageItem({ mediaName: 'a.png' }), ...over };
        expect(readEigenClipboard(raw({ version: 1, items: [item] }))?.items).toEqual([]);
    });

    test('one bad item does not take the good ones with it', () => {
        // The old filter ran inside the try, so a null entry threw and nulled the WHOLE payload.
        const good: EigenClipboardTextItem = { type: 'text', text: 'keep me', width: 10, height: 10 };
        const cd = raw({ version: 1, items: [null, { type: 'text', width: 1, height: 1 }, good] });
        expect(readEigenClipboard(cd)?.items).toEqual([good]);
    });

    test('a valid payload still round-trips whole', () => {
        const data = sampleData();
        expect(readEigenClipboard(stubClipboard({ [EIGEN_MIME]: JSON.stringify(data) }))).toEqual(data);
    });
});

describe('chart items', () => {
    const inline = newChartSpecParts(sampleChartSpec('column'));
    const range = newChartSpecParts({
        ...sampleChartSpec('column'),
        data: { source: 'range', categories: null, series: [] },
    });
    const raw = (item: unknown): DataTransfer =>
        stubClipboard({ [EIGEN_MIME]: JSON.stringify({ version: 1, items: [item] }) });

    const look = {
        fill: serializeFill({ type: 'solid', color: '#ffeeaa', style: 'zigzag' }),
        strokeColor: '#336699',
        strokeWidth: 4,
        strokeStyle: 'dotted',
        corners: 'curved',
        roughness: 2,
        seed: 77,
        color: '#ffffff',
        axisColor: '#112233',
        axisWidth: 3,
        axisStyle: 'dashed',
        seriesFillStyle: 'hachure',
        seriesStrokeWidth: 1,
    } as const;
    const box = { width: 600, height: 371 };
    const good: EigenClipboardItem = { type: 'chart', parts: inline, ...box, look };
    const utf8 = (text: string) => new TextEncoder().encode(text).length;

    test('a chart with inline data builds an item at its box, with no angle, its parts as given and its look', () => {
        const item = buildChartClipboardItem({ chart: inline, box: { width: 600.5, height: 371.25 }, look });
        expect(item).toEqual({ type: 'chart', parts: inline, width: 600.5, height: 371.25, look });
        if (item) expect(readClipboardBox(item)).toEqual({ width: 600.5, height: 371.25, angle: undefined });
    });

    test('a chart that has no look of its own copies flat', () => {
        const item = buildChartClipboardItem({ chart: inline, box, look: {} });
        expect(item?.look).toEqual(FLAT_CHART_LOOK);
    });

    // Each part is the text its host stores, so one that doesn't parse reads the same on the other side.
    test('the item carries the eight parts as stored text, one that does not parse too, and no other key', () => {
        const chart = { ...inline, specTitle: '{"text":', specFuture: '{"later":true}', id: 'c1', width: 9 };
        const item = buildChartClipboardItem({ chart, box, look });
        expect(item?.parts).toEqual({ ...inline, specTitle: '{"text":' });
        expect(readEigenClipboard(raw(item))?.items).toEqual(item ? [item] : []);
    });

    test('a range, unreadable or oversized chart builds no item', () => {
        const oversized = { ...inline, specTitle: JSON.stringify({ text: 'x'.repeat(70 * 1024) }) };
        for (const chart of [range, { ...inline, specData: '{' }, oversized, {}]) {
            expect(buildChartClipboardItem({ chart, box, look })).toBeNull();
        }
    });

    test('the reader keeps a chart with inline data and drops any other', () => {
        expect(readEigenClipboard(raw(good))?.items).toEqual([good]);
        for (const parts of [range, { ...inline, specData: 'null' }, 'null', 42, undefined]) {
            expect(readEigenClipboard(raw({ ...good, parts }))?.items).toEqual([]);
        }
        expect(readEigenClipboard(raw({ ...good, height: Number.NaN }))?.items).toEqual([]);
    });

    // The limits a host's read applies, so a paste stores the parts as they came.
    test('the reader refuses parts past the byte or depth limit, a key that is no part, and a part that is no text', () => {
        const used = Object.values(inline).reduce((sum, text) => sum + utf8(text), 0);
        const room = MAX_CHART_SPEC_BYTES - used + utf8(inline.specLegend);
        const padded = (bytes: number) => ({ ...inline, specLegend: 'x'.repeat(bytes) });
        const [atLimit] = readEigenClipboard(raw({ ...good, parts: padded(room) }))?.items ?? [];
        expect(atLimit?.type === 'chart' && readChartSpec(newChartSpecParts(atLimit.parts)).spec).not.toBeNull();
        const deep = `${'['.repeat(MAX_CHART_SPEC_DEPTH + 1)}${']'.repeat(MAX_CHART_SPEC_DEPTH + 1)}`;
        const refused = [
            padded(room + 1),
            { ...inline, specLegend: deep },
            { ...inline, specFuture: '{}' },
            { ...inline, specPoints: { 'a/1': '{}' } },
            { ...inline, future: '{}' },
            { ...inline, chart: {} },
        ];
        for (const parts of refused) expect(readEigenClipboard(raw({ ...good, parts }))?.items).toEqual([]);
    });

    // The wire is any page's to write; the canvas reader's validators judge the look, and a missing one reads flat.
    test('the reader reads the look through the chart look validators', () => {
        const item = { type: 'chart', parts: inline, width: 600, height: 371 } as const;
        expect(readEigenClipboard(raw(item))?.items).toEqual([{ ...item, look: FLAT_CHART_LOOK }]);
        expect(readEigenClipboard(raw({ ...item, look: 'rough' }))?.items).toEqual([
            { ...item, look: FLAT_CHART_LOOK },
        ]);
        const hostile = { ...look, color: 'url(#x)', roughness: 1e9, extra: 'x' };
        expect(readEigenClipboard(raw({ ...item, look: hostile }))?.items).toEqual([
            { ...item, look: { ...look, color: FLAT_CHART_LOOK.color, roughness: 10 } },
        ]);
    });
});

// A clipboard that holds one item of these types and texts.
const clipboardItem = (held: Record<string, string>): ClipboardItem => ({
    presentationStyle: 'unspecified',
    types: Object.keys(held),
    getType: async (type: string) => new Blob([held[type]], { type }),
});

// A menu row has no paste event, so it reads the clipboard itself and hands the paste what a ⌘V would have had.
describe('a paste from a menu row', () => {
    test('a refused read pastes nothing and says to press the key', async () => {
        const toastError = spyOn(toast, 'error');
        const read = spyOn(navigator.clipboard, 'read').mockRejectedValue(
            new DOMException('Denied', 'NotAllowedError'),
        );
        const pasted: DataTransfer[] = [];
        await pasteFromClipboard((data) => pasted.push(data));
        expect(pasted).toEqual([]);
        expect(toastError).toHaveBeenCalledTimes(1);
        expect(String(toastError.mock.calls[0][0])).toStartWith('Your browser blocks Paste from a menu. Press ');
        read.mockRestore();
        toastError.mockRestore();
    });

    test('a read the browser allows hands the paste its html and text', async () => {
        const item = clipboardItem({ 'text/html': '<b>1</b>', 'text/plain': '1' });
        const toastError = spyOn(toast, 'error');
        const read = spyOn(navigator.clipboard, 'read').mockResolvedValue([item]);
        const pasted: DataTransfer[] = [];
        await pasteFromClipboard((data) => pasted.push(data));
        expect(pasted.map((data) => [data.getData('text/html'), data.getData('text/plain')])).toEqual([
            ['<b>1</b>', '1'],
        ]);
        expect(toastError).not.toHaveBeenCalled();
        read.mockRestore();
        toastError.mockRestore();
    });

    test('a paste of the text alone takes neither the html nor an image, and its notice names its own key', async () => {
        const toastError = spyOn(toast, 'error');
        const held = clipboardItem({ 'text/html': '<b>1</b>', 'text/plain': '1', 'image/png': 'pixels' });
        const read = spyOn(navigator.clipboard, 'read').mockResolvedValueOnce([held]);
        const pasted: [DataTransfer, boolean][] = [];
        await pasteFromClipboard((...handed) => pasted.push(handed), { textOnly: true });
        expect(
            pasted.map(([data, textOnly]) => [
                [...data.types],
                data.getData('text/plain'),
                data.files.length,
                textOnly,
            ]),
        ).toEqual([[['text/plain'], '1', 0, true]]);
        read.mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'));
        await pasteFromClipboard((...handed) => pasted.push(handed), { textOnly: true });
        expect(pasted).toHaveLength(1);
        expect(String(toastError.mock.calls[0][0])).toEndWith(`Press ${hotkeyLabel('Mod+Shift+V')} instead.`);
        read.mockRestore();
        toastError.mockRestore();
    });
});
