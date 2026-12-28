// The orientation mark of a photo an import brings in. A camera stores a photo as its sensor lies and marks how to turn
// it. Office and LibreOffice ignore that mark and turn the shape instead, while a browser, sharp and WeasyPrint follow
// it, so the photo would turn twice. importMedia clears the mark here as it reads a part, in the bytes and with no new
// encode.

const START_OF_SCAN = 0xda;
const APP1 = 0xe1;
const ORIENTATION = 0x0112;
const SHORT = 3;

// Marks 2 to 4 are the mirrors and the half turn, and 5 to 8 turn a photo a quarter. A document that can turn its picture
// a quarter takes them all cleared, and one that can't leaves that turn to the photo.
export const LAST_MARK = { halfTurn: 4, quarterTurn: 8 } as const;
export type LastMark = (typeof LAST_MARK)[keyof typeof LAST_MARK];

// A copy of the photo with a mark from 2 to `lastMark` set to upright, or the bytes given where there is none.
export function uprightJpeg(jpeg: Buffer, lastMark: LastMark): Buffer {
    if (jpeg.length < 2 || jpeg.readUInt16BE(0) !== 0xffd8) return jpeg;
    for (let at = 2; at + 4 <= jpeg.length && jpeg[at] === 0xff && jpeg[at + 1] !== START_OF_SCAN; ) {
        const length = jpeg.readUInt16BE(at + 2);
        const end = at + 2 + length;
        if (length < 2 || end > jpeg.length) break;
        const mark = jpeg[at + 1] === APP1 ? orientationMark(jpeg.subarray(at + 4, end)) : undefined;
        if (mark) {
            if (mark.value < 2 || mark.value > lastMark) break;
            const upright = Buffer.from(jpeg);
            // The mark's two bytes, in the order the block has them.
            upright.set(mark.littleEndian ? [1, 0] : [0, 1], at + 4 + mark.at);
            return upright;
        }
        at = end;
    }
    return jpeg;
}

// The orientation in an EXIF block's first IFD, and where in the block it is.
function orientationMark(block: Buffer): { at: number; value: number; littleEndian: boolean } | undefined {
    const header = block.toString('latin1', 0, 10);
    const littleEndian = header === 'Exif\0\0II*\0';
    if (!littleEndian && header !== 'Exif\0\0MM\0*') return undefined;
    const tiff = new DataView(block.buffer, block.byteOffset + 6, block.length - 6);
    const short = (at: number) => tiff.getUint16(at, littleEndian);
    if (tiff.byteLength < 8) return undefined;
    const first = tiff.getUint32(4, littleEndian) + 2;
    if (first > tiff.byteLength) return undefined;
    // The count is the file's claim, so the block's own end bounds it too.
    const end = Math.min(first + short(first - 2) * 12, tiff.byteLength - 11);
    for (let entry = first; entry < end; entry += 12) {
        const isMark = short(entry) === ORIENTATION && short(entry + 2) === SHORT;
        if (isMark && tiff.getUint32(entry + 4, littleEndian) === 1)
            return { at: 6 + entry + 8, value: short(entry + 8), littleEndian };
    }
    return undefined;
}
