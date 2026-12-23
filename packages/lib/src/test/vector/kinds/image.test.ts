import { describe, expect, test } from 'bun:test';
import { ELEMENT_KINDS } from '../../../vector/kinds';
import { outlinePath, rectOutline } from '../../../vector/outline';
import { readElementFromFields } from '../../../vector/read-vector';
import type { VectorImageElement } from '../../../vector/types';
import { image } from '../element-factories';

// Unless a case says otherwise the picture resolves; these are about the border drawn around it.
function makeImage(over: Partial<VectorImageElement> = {}): VectorImageElement {
    return image({ id: 'im1', mediaName: 'p.png', ...over });
}

function svgOf(el: VectorImageElement): string {
    const out = ELEMENT_KINDS.image.render(el, { resolveMedia: () => 'https://example.test/p.png' });
    if ('html' in out) throw new Error('an image must render svg');
    return out.svg;
}

describe('image border', () => {
    test('a stroked image draws its outline on top of the picture', () => {
        const svg = svgOf(makeImage({ strokeColor: '#1e1e1e', strokeWidth: 2, corners: 'straight' }));
        expect(svg).toContain('stroke="#1e1e1e"');
        expect(svg).toContain('stroke-width="2"');
        expect(svg).toContain('fill="none"');
        // The border is drawn AFTER the image, or the picture paints over it.
        expect(svg.indexOf('<image')).toBeLessThan(svg.lastIndexOf('stroke='));
    });

    test('the border is the roughjs drawable the shapes draw, not a plain outline', () => {
        const bordered = { strokeColor: '#1e1e1e', strokeWidth: 2, corners: 'straight', roughness: 1 } as const;
        const svg = svgOf(makeImage({ ...bordered, seed: 5 }));
        const border = svg.slice(svg.indexOf('<g stroke-linecap="round">'));
        expect(border).toStartWith('<g stroke-linecap="round">');
        // roughjs draws each edge twice, so the border is many subpaths where the silhouette is one.
        const d = border.match(/\sd="([^"]+)"/)?.[1] ?? '';
        expect(d.match(/M/g)?.length ?? 0).toBeGreaterThan(1);
        expect(d).not.toBe(outlinePath(rectOutline({ x: 0, y: 0, width: 100, height: 60 }, 0, 0)));
        // The jitter is the stored seed's, so the same box renders byte-identically every time.
        expect(svgOf(makeImage({ ...bordered, seed: 5 }))).toBe(svg);
        expect(svgOf(makeImage({ ...bordered, seed: 6 }))).not.toBe(svg);
    });

    test('a rounded image still clips its picture to the silhouette path', () => {
        const rounded = svgOf(
            makeImage({ strokeColor: '#111', strokeWidth: 1, corners: 'round', width: 200, height: 80 }),
        );
        const d = outlinePath(rectOutline({ x: 0, y: 0, width: 200, height: 80 }, 40, 0));
        expect(rounded).toContain(`<clipPath id="image-clip-im1"><path d="${d}"/></clipPath>`);
        expect(rounded).toContain('<g stroke-linecap="round">');
    });

    test('a transparent stroke colour or zero width draws no border', () => {
        expect(svgOf(makeImage({ strokeColor: 'transparent', strokeWidth: 2 }))).not.toContain('stroke=');
        expect(svgOf(makeImage({ strokeColor: '#111', strokeWidth: 0 }))).not.toContain('stroke=');
    });

    test('strokeStyle becomes a dash array, like every other kind', () => {
        expect(svgOf(makeImage({ strokeColor: '#111', strokeWidth: 2, strokeStyle: 'dashed' }))).toContain(
            'stroke-dasharray=',
        );
    });

    test('unresolvable media draws a placeholder and the border, so the box stays visible', () => {
        const out = ELEMENT_KINDS.image.render(makeImage({ strokeColor: '#111', strokeWidth: 2 }), {
            resolveMedia: () => null,
        });
        if ('html' in out) throw new Error('an image must render svg');
        expect(out.svg).not.toContain('<image');
        expect(out.svg).toContain('stroke-dasharray');
        expect(out.svg).toContain('stroke="#111"');
    });

    test('an unbordered image whose media is missing still draws the placeholder', () => {
        const out = ELEMENT_KINDS.image.render(makeImage({ strokeColor: 'transparent' }), {
            resolveMedia: () => null,
        });
        expect(!('html' in out) && out.svg).not.toBe('');
    });

    // paintsNothing says exactly this, so the empty-outline ring and the render agree.
    test('an image with no media name and no border renders nothing', () => {
        const out = ELEMENT_KINDS.image.render(makeImage({ mediaName: '', strokeColor: 'transparent' }), {
            resolveMedia: () => null,
        });
        expect(!('html' in out) && out.svg).toBe('');
    });

    test('an image with no media name but a border draws the border alone', () => {
        const out = ELEMENT_KINDS.image.render(makeImage({ mediaName: '', strokeColor: '#111', strokeWidth: 2 }), {
            resolveMedia: () => null,
        });
        if ('html' in out) throw new Error('an image must render svg');
        expect(out.svg).toContain('stroke="#111"');
        expect(out.svg).not.toContain('stroke-dasharray');
    });
});

describe('a cropped or flipped image', () => {
    const box = { width: 200, height: 100, corners: 'straight' } as const;
    const placed = (svg: string) => svg.match(/<image ([^>]*?) href=/)?.[1];
    const clipOf = (svg: string) => svg.match(/<clipPath id="image-clip-im1"><path d="([^"]*)"/)?.[1];

    test.each([
        ['inward', '0.5 0.25 0.25 0.25', 'x="-400" y="-50" width="800" height="200"'],
        ['outward', '-0.5 -1 -0.5 0', 'x="50" y="50" width="100" height="50"'],
    ])('an %s crop places the whole picture and clips it to the frame', (_, crop, placement) => {
        const svg = svgOf(makeImage({ ...box, crop }));
        expect(placed(svg)).toBe(placement);
        expect(clipOf(svg)).toBe(outlinePath(rectOutline({ x: 0, y: 0, ...box }, 0, 0)));
        expect(svg).toContain('<g clip-path="url(#image-clip-im1)"><image');
    });

    test('rounded corners clip a crop to the rounded frame', () => {
        const svg = svgOf(makeImage({ ...box, crop: '0.5 0 0 0', corners: 'round' }));
        expect(placed(svg)).toBe('x="-200" y="0" width="400" height="100"');
        expect(clipOf(svg)).toBe(outlinePath(rectOutline({ x: 0, y: 0, ...box }, 50, 0)));
    });

    test('a crop leaves the fit unused, whichever it is', () => {
        const svgs = (['contain', 'cover', 'fill'] as const).map((objectFit) =>
            svgOf(makeImage({ ...box, crop: '0.5 0 0 0', objectFit })),
        );
        expect(svgs[0]).toContain('preserveAspectRatio="none"');
        expect(new Set(svgs).size).toBe(1);
    });

    test.each([
        ['flipH', { flipH: true }, 'translate(200 0) scale(-1 1)'],
        ['flipV', { flipV: true }, 'translate(0 100) scale(1 -1)'],
        ['both', { flipH: true, flipV: true }, 'translate(200 100) scale(-1 -1)'],
    ])('%s mirrors the clipped picture about the frame and leaves the border as it is', (_, flips, transform) => {
        const look = { ...box, crop: '0.5 0 0 0', strokeColor: '#111111', strokeWidth: 2, roughness: 1 };
        const plain = svgOf(makeImage(look));
        const border = plain.slice(plain.indexOf('<g stroke-linecap'));
        const picture = plain.slice(plain.indexOf('<g clip-path'), plain.indexOf('<g stroke-linecap'));
        const svg = svgOf(makeImage({ ...look, ...flips }));
        expect(svg).toEndWith(`<g transform="${transform}">${picture}</g>${border}`);
    });

    test('a flip without a crop keeps the fit', () => {
        const svg = svgOf(makeImage({ ...box, flipH: true, objectFit: 'cover' }));
        expect(svg).toContain(
            '<g transform="translate(200 0) scale(-1 1)"><image x="0" y="0" width="200" height="100"',
        );
        expect(svg).toContain('preserveAspectRatio="xMidYMid slice"');
    });

    test('without a crop or a flip an image draws as it always did', () => {
        expect(svgOf(makeImage({ ...box, strokeColor: 'transparent' }))).toBe(
            '<image x="0" y="0" width="200" height="100" href="https://example.test/p.png" preserveAspectRatio="xMidYMid meet"/>',
        );
        expect(svgOf(makeImage({ ...box, strokeColor: 'transparent', corners: 'round' }))).toBe(
            `<defs><clipPath id="image-clip-im1"><path d="${outlinePath(rectOutline({ x: 0, y: 0, ...box }, 50, 0))}"/></clipPath></defs><g clip-path="url(#image-clip-im1)"><image x="0" y="0" width="200" height="100" href="https://example.test/p.png" preserveAspectRatio="xMidYMid meet"/></g>`,
        );
    });

    test('a stored junk value reads as no crop and no flip', () => {
        const read = (fields: Record<string, unknown>) => {
            const el = readElementFromFields(new Map(Object.entries({ ...makeImage(), ...fields })));
            if (el?.type !== 'image') throw new Error('no image read');
            return [el.crop, el.flipH, el.flipV];
        };
        expect(read({ crop: '0.1 0 0.25 0', flipH: true, flipV: true })).toEqual(['0.1 0 0.25 0', true, true]);
        expect(read({ crop: '0.5 0 0.5 0', flipH: 1, flipV: 'true' })).toEqual(['', false, false]);
        expect(read({ crop: 'url(#x)', flipH: null })).toEqual(['', false, false]);
        expect(read({ crop: undefined, flipH: undefined, flipV: undefined })).toEqual(['', false, false]);
    });
});
