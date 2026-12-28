// The size a picture has by itself, as LibreOffice reads it from the file: its pixels at the density it states, or at 96
// to the inch where it states none. OpenDocument gives a crop in lengths of that size, so its readers and writers turn
// a crop into shares of the picture and back through naturalSize. A density in a photo's EXIF counts for nothing.

const POINTS_PER_INCH = 72;
const DEFAULT_DPI = 96;
const INCHES_PER_METER = 1 / 0.0254;
const INCHES_PER_CENTIMETER = 1 / 2.54;

// Room for the prolog and the doctype before an SVG's root.
const SVG_HEAD_BYTES = 8192;

type Size = { width: number; height: number };

// In points, or undefined for bytes that hold no size of a type a slide draws.
export function naturalSize(bytes: Uint8Array): Size | undefined {
    const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const start = data.toString('latin1', 0, 12);
    const size = start.startsWith('\x89PNG')
        ? pngSize(data)
        : start.startsWith('\xff\xd8')
          ? jpegSize(data)
          : start.startsWith('GIF8') && data.length >= 10
            ? atDpi(data.readUInt16LE(6), data.readUInt16LE(8))
            : start.startsWith('RIFF') && start.endsWith('WEBP')
              ? webpSize(data)
              : svgSize(data);
    return size && [size.width, size.height].every((side) => side > 0 && Number.isFinite(side)) ? size : undefined;
}

function atDpi(width: number, height: number, x = DEFAULT_DPI, y = DEFAULT_DPI): Size {
    const known = x > 0 && y > 0;
    return {
        width: (width / (known ? x : DEFAULT_DPI)) * POINTS_PER_INCH,
        height: (height / (known ? y : DEFAULT_DPI)) * POINTS_PER_INCH,
    };
}

function pngSize(data: Buffer): Size | undefined {
    if (data.length < 24) return undefined;
    const [width, height] = [data.readUInt32BE(16), data.readUInt32BE(20)];
    for (let at = 8; at + 17 <= data.length; at += 12 + data.readUInt32BE(at)) {
        const type = data.toString('latin1', at + 4, at + 8);
        if (type === 'IDAT') break;
        // In pixels per meter, or in no unit at all.
        if (type === 'pHYs' && data[at + 16] === 1)
            return atDpi(
                width,
                height,
                data.readUInt32BE(at + 8) / INCHES_PER_METER,
                data.readUInt32BE(at + 12) / INCHES_PER_METER,
            );
    }
    return atDpi(width, height);
}

function jpegSize(data: Buffer): Size | undefined {
    let density: [x: number, y: number] | [] = [];
    for (let at = 2; at + 9 <= data.length && data[at] === 0xff; ) {
        const marker = data[at + 1];
        if (marker === 0xff) {
            at++;
            continue;
        }
        const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (isFrame) return atDpi(data.readUInt16BE(at + 7), data.readUInt16BE(at + 5), ...density);
        if (marker === 0xe0 && at + 16 <= data.length && data.toString('latin1', at + 4, at + 8) === 'JFIF') {
            // Per inch or per centimeter, or the shape of a pixel alone.
            const perInch = [0, 1, 1 / INCHES_PER_CENTIMETER][data[at + 11]] ?? 0;
            density = [data.readUInt16BE(at + 12) * perInch, data.readUInt16BE(at + 14) * perInch];
        }
        at += 2 + data.readUInt16BE(at + 2);
    }
    return undefined;
}

function webpSize(data: Buffer): Size | undefined {
    if (data.length < 30) return undefined;
    const chunk = data.toString('latin1', 12, 16);
    if (chunk === 'VP8X') return atDpi(data.readUIntLE(24, 3) + 1, data.readUIntLE(27, 3) + 1);
    if (chunk === 'VP8 ') return atDpi(data.readUInt16LE(26) & 0x3fff, data.readUInt16LE(28) & 0x3fff);
    const bits = data.readUInt32LE(21);
    return atDpi((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
}

const POINTS_PER_UNIT: ReadonlyMap<string, number> = new Map([
    ['', POINTS_PER_INCH / DEFAULT_DPI],
    ['px', POINTS_PER_INCH / DEFAULT_DPI],
    ['pt', 1],
    ['pc', 12],
    ['in', POINTS_PER_INCH],
    ['cm', POINTS_PER_INCH / 2.54],
    ['mm', POINTS_PER_INCH / 25.4],
]);

// A side its root leaves out, or gives as a percentage, is the viewBox's.
function svgSize(data: Buffer): Size {
    const [, , width = 0, height = 0] = (svgRootAttribute(data, 'viewBox') ?? '')
        .trim()
        .split(/[\s,]+/)
        .map(Number);
    const side = (name: 'width' | 'height', box: number) => {
        const [, number, unit = ''] =
            svgRootAttribute(data, name)
                ?.trim()
                .match(/^([\d.]+)\s*([a-z]*)$/) ?? [];
        const points = POINTS_PER_UNIT.get(unit);
        return number && points ? Number(number) * points : (box * POINTS_PER_INCH) / DEFAULT_DPI;
    };
    return { width: side('width', width), height: side('height', height) };
}

// What the root of an SVG states, or undefined for bytes that hold none.
export function svgRootAttribute(data: Buffer, name: 'width' | 'height' | 'viewBox'): string | undefined {
    const root = data.toString('utf8', 0, SVG_HEAD_BYTES).match(/<svg\s[^>]*>/)?.[0];
    return root?.match(new RegExp(`\\s${name}=["']([^"']*)["']`))?.[1];
}
