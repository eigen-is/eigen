// A JPEG's first bytes with the EXIF block a camera writes, without a picture: what an import patches is all before it.

const u16 = (value: number, littleEndian: boolean) =>
    littleEndian ? [value & 0xff, value >> 8] : [value >> 8, value & 0xff];
const u32 = (value: number, littleEndian: boolean) =>
    littleEndian
        ? [...u16(value & 0xffff, true), ...u16(value >>> 16, true)]
        : [...u16(value >>> 16, false), ...u16(value & 0xffff, false)];
const ascii = (text: string) => [...Buffer.from(text, 'latin1')];

export type ExifParts = {
    littleEndian?: boolean;
    magic?: number;
    ifdAt?: number;
    count?: number;
    type?: number;
    values?: number;
};

// The APP1 segment: one IFD of the camera's make, the orientation `mark` and the resolution unit.
export function exifSegment(mark: number, parts: ExifParts = {}): number[] {
    const { littleEndian = false, magic = 42, ifdAt = 8, count = 3, type = 3, values = 1 } = parts;
    const short = (value: number) => u16(value, littleEndian);
    const long = (value: number) => u32(value, littleEndian);
    const entry = (tag: number, kind: number, amount: number, value: number[]) => [
        ...short(tag),
        ...short(kind),
        ...long(amount),
        ...value,
    ];
    const body = [
        ...ascii('Exif\0\0'),
        ...ascii(littleEndian ? 'II' : 'MM'),
        ...short(magic),
        ...long(ifdAt),
        ...short(count),
        ...entry(0x010f, 2, 4, ascii('Cam\0')),
        ...entry(0x0112, type, values, [...short(mark), 0, 0]),
        ...entry(0x0128, 3, 1, [...short(2), 0, 0]),
        ...long(0),
    ];
    return segment(0xe1, body);
}

export function segment(marker: number, body: number[]): number[] {
    return [0xff, marker, ...u16(body.length + 2, false), ...body];
}

const SCAN = [0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9];

export function jpegOf(...segments: number[][]): Buffer {
    return Buffer.from([0xff, 0xd8, ...segments.flat(), ...SCAN]);
}

export function markedJpeg(mark: number, parts?: ExifParts): Buffer {
    return jpegOf(segment(0xe0, ascii('JFIF\0\x01\x01')), exifSegment(mark, parts), segment(0xdb, [0, 1, 2]));
}
