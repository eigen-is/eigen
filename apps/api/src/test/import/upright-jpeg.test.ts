import { describe, expect, test } from 'bun:test';
import sharp from 'sharp';
import { LAST_MARK, uprightJpeg } from '../../lib/import/upright-jpeg';
import { exifSegment, jpegOf, markedJpeg, segment } from '../fixtures/marked-jpeg';

const XMP = segment(0xe1, [...Buffer.from('http://ns.adobe.com/xap/1.0/\0<x/>', 'latin1')]);

describe('a photo whose EXIF turns it', () => {
    test.each([2, 3, 4, 5, 6, 7, 8])('turned by mark %d, it reads upright, and no other byte changes', (mark) => {
        for (const littleEndian of [false, true]) {
            const photo = markedJpeg(mark, { littleEndian });
            const before = Buffer.from(photo);
            expect(uprightJpeg(photo, LAST_MARK.quarterTurn)).toEqual(markedJpeg(1, { littleEndian }));
            expect(photo).toEqual(before);
        }
    });

    test('a mark past the last one to clear stays', () => {
        expect(uprightJpeg(markedJpeg(4), LAST_MARK.halfTurn)).toEqual(markedJpeg(1));
        const quarter = markedJpeg(5);
        expect(uprightJpeg(quarter, LAST_MARK.halfTurn)).toBe(quarter);
    });

    test('the EXIF is found behind another APP1 segment', () => {
        expect(uprightJpeg(jpegOf(XMP, exifSegment(6)), LAST_MARK.quarterTurn)).toEqual(jpegOf(XMP, exifSegment(1)));
    });

    test('a real photo decodes to the pixels it stores', async () => {
        const pixels = Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 255, 255, 0]);
        const photo = await sharp(pixels, { raw: { width: 3, height: 2, channels: 3 } })
            .withMetadata({ orientation: 6 })
            .jpeg()
            .toBuffer();
        const drawn = (jpeg: Buffer) => sharp(jpeg).rotate().raw().toBuffer({ resolveWithObject: true });
        const stored = await sharp(photo).raw().toBuffer();
        expect((await drawn(photo)).info).toMatchObject({ width: 2, height: 3 });
        const upright = await drawn(uprightJpeg(photo, LAST_MARK.quarterTurn));
        expect(upright.info).toMatchObject({ width: 3, height: 2 });
        expect(upright.data).toEqual(stored);
    });
});

describe('a photo that stays as it is', () => {
    test.each<[string, Buffer]>([
        ['with no mark', jpegOf(segment(0xe0, [1, 2, 3]))],
        ['already upright', markedJpeg(1)],
        ['with mark 0', markedJpeg(0)],
        ['with mark 9', markedJpeg(9)],
        ['whose TIFF magic is wrong', markedJpeg(6, { magic: 43 })],
        ['whose first IFD lies past the block', markedJpeg(6, { ifdAt: 60_000 })],
        ['whose first IFD lies 4 GB on', markedJpeg(6, { ifdAt: 0xffffffff })],
        ['whose IFD counts too few entries to reach the mark', markedJpeg(6, { count: 1 })],
        ['whose mark is a LONG', markedJpeg(6, { type: 4 })],
        ['whose mark is two values', markedJpeg(6, { values: 2 })],
        ['whose EXIF comes after the picture starts', jpegOf([0xff, 0xda, 0, 2], exifSegment(6))],
        ['whose EXIF follows bytes that are no segment', jpegOf([0, 0, 0, 2], exifSegment(6))],
        ['whose segment has no length', jpegOf([0xff, 0xe0, 0, 0], exifSegment(6))],
        ['whose EXIF is empty', jpegOf(segment(0xe1, [...Buffer.from('Exif\0\0', 'latin1')]))],
        ['whose EXIF ends at its magic', jpegOf(segment(0xe1, [...Buffer.from('Exif\0\0II*\0', 'latin1')]))],
        ['that is no JPEG', Buffer.from('GIF89a')],
        ['with no bytes', Buffer.alloc(0)],
    ])('one %s', (_, photo) => {
        expect(uprightJpeg(photo, LAST_MARK.quarterTurn)).toBe(photo);
    });

    test('one cut off anywhere before the end of its EXIF', () => {
        const photo = markedJpeg(6);
        const end = photo.indexOf(Buffer.from([0xff, 0xdb]));
        for (let length = 0; length < end; length++) {
            const cut = photo.subarray(0, length);
            expect(uprightJpeg(cut, LAST_MARK.quarterTurn)).toBe(cut);
        }
        expect(uprightJpeg(photo.subarray(0, end), LAST_MARK.quarterTurn)).toEqual(markedJpeg(1).subarray(0, end));
    });

    test('an IFD that counts more entries than its block holds is read to the end of the block', () => {
        expect(uprightJpeg(markedJpeg(6, { count: 65_535 }), LAST_MARK.quarterTurn)).toEqual(
            markedJpeg(1, { count: 65_535 }),
        );
        const markless = markedJpeg(6, { count: 65_535, type: 4 });
        expect(uprightJpeg(markless, LAST_MARK.quarterTurn)).toBe(markless);
    });
});
