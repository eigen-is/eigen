import { describe, expect, test } from 'bun:test';
import { naturalSize } from '../../lib/core/image-size';

const u16 = (...values: number[]) => values.flatMap((value) => [value >> 8, value & 255]);
const u32 = (...values: number[]) => values.flatMap((value) => u16(value >>> 16, value & 0xffff));
const ascii = (text: string) => [...Buffer.from(text, 'latin1')];

const pngChunk = (type: string, data: number[]) => [...u32(data.length), ...ascii(type), ...data, 0, 0, 0, 0];
const png = (...chunks: number[][]) =>
    Uint8Array.from([
        ...ascii('\x89PNG\r\n\x1a\n'),
        ...pngChunk('IHDR', [...u32(300, 150), 8, 2, 0, 0, 0]),
        ...chunks.flat(),
        ...pngChunk('IDAT', [0]),
    ]);
// A density of 300 to the inch, in the meters a PNG counts in.
const DENSE = 11_811;

const segment = (marker: number, data: number[]) => [0xff, marker, ...u16(data.length + 2), ...data];
const jfif = (unit: number, x: number, y: number) =>
    segment(0xe0, [...ascii('JFIF\0'), 1, 2, unit, ...u16(x, y), 0, 0]);
const jpeg = (...segments: number[][]) =>
    Uint8Array.from([0xff, 0xd8, ...segments.flat(), ...segment(0xc0, [8, ...u16(150, 300), 3])]);

// Its header fields count from byte 20, after the names and sizes of the file and its first chunk.
const webp = (chunk: string, header: number[]) =>
    Uint8Array.from([...ascii('RIFF'), 0, 0, 0, 0, ...ascii(`WEBP${chunk}`), 0, 0, 0, 0, ...header]);

const svg = (attributes: string) => Buffer.from(`<?xml version="1.0"?>\n<svg xmlns="x" ${attributes}><g/></svg>`);

describe('the size a picture has by itself, in points', () => {
    test.each([
        ['a png that states no density', png(), 225, 112.5],
        ['a png of 300 dpi', png(pngChunk('pHYs', [...u32(DENSE, DENSE), 1])), 72, 36],
        ['a png that states the shape of its pixels alone', png(pngChunk('pHYs', [...u32(1, 2), 0])), 225, 112.5],
        ['a png of no density at all', png(pngChunk('pHYs', [...u32(0, 0), 1])), 225, 112.5],
        ['a jpeg without a JFIF header', jpeg(), 225, 112.5],
        ['a jpeg of 144 dpi', jpeg(jfif(1, 144, 144)), 150, 75],
        ['a jpeg of 100 to the centimeter', jpeg(jfif(2, 100, 100)), 85.04, 42.52],
        ['a jpeg that states the shape of its pixels alone', jpeg(jfif(0, 1, 1)), 225, 112.5],
        ['a gif', Uint8Array.from([...ascii('GIF89a'), 44, 1, 150, 0]), 225, 112.5],
        ['a webp with an extended header', webp('VP8X', [0, 0, 0, 0, 43, 1, 0, 149, 0, 0]), 225, 112.5],
        ['a lossy webp', webp('VP8 ', [0, 0, 0, 0x9d, 1, 0x2a, 44, 1, 150, 0]), 225, 112.5],
        ['a lossless webp', webp('VP8L', [0x2f, 43, 0x41, 37, 0, 0, 0, 0, 0, 0]), 225, 112.5],
        ['an svg in centimeters', svg('width="2.54cm" height="1in"'), 72, 72],
        ['an svg in px', svg('width="96" height="48px"'), 72, 36],
        ['an svg with a view box alone', svg('viewBox="0 0 96 48"'), 72, 36],
        ['an svg with spaces around its sides', svg('width=" 1 in " height=" 48 "'), 72, 36],
        ['an svg as wide as its place', svg('width="100%" height="48" viewBox="0 0 96 48"'), 72, 36],
    ])('%s', (_name, bytes, width, height) => {
        const size = naturalSize(bytes);
        expect(size?.width).toBeCloseTo(width, 1);
        expect(size?.height).toBeCloseTo(height, 1);
    });

    test.each([
        ['no picture', Buffer.from('hello')],
        ['no bytes', new Uint8Array()],
        ['a png cut in its header', png().subarray(0, 20)],
        ['a webp cut in its header', webp('VP8X', [0, 0, 0, 0, 43])],
        ['a jpeg without a frame', Uint8Array.from([0xff, 0xd8, 0xff, 0xd9])],
        [
            'a jpeg whose segments run past its end',
            Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 0, 0, 0, 0, 0, 0]),
        ],
        ['an svg of no size', svg('width="0" height="0"')],
        ['an svg without end', svg('viewBox="0 0 Infinity 5"')],
        ['an svg wider than a number holds', svg(`width="${'9'.repeat(400)}" height="5"`)],
    ])('%s has none', (_name, bytes) => {
        expect(naturalSize(bytes)).toBeUndefined();
    });
});
