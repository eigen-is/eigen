import { describe, expect, test } from 'bun:test';
import { cropCss, cropPlacement, fitCrop, isReshaped, parseCrop, serializeCrop } from '../../vector/image-crop';

const crop = (l: number, t: number, r: number, b: number) => ({ l, t, r, b });

describe('a stored crop', () => {
    test.each([
        ['into the picture', crop(0.1073, 0.20036, 0.29942, 0.00179), '0.1073 0.20036 0.29942 0.00179'],
        ['past its edge', crop(-0.10058, 0, 0.19653, 0.00301), '-0.10058 0 0.19653 0.00301'],
        ['the smallest side', crop(0, 0, 0.00001, 0), '0 0 0.00001 0'],
        ['the most empty space', crop(-1000, 0, -1000, 0), '-1000 0 -1000 0'],
        ['the least left of an axis', crop(0, 0.49975, 0, 0.49975), '0 0.49975 0 0.49975'],
        ['space left and nearly all cut off right', crop(-0.5, 0, 0.99999, 0), '-0.5 0 0.99999 0'],
    ])('%s is written and read back', (_, value, text) => {
        expect(serializeCrop(value)).toBe(text);
        expect(parseCrop(text)).toEqual(value);
    });

    test('a side is rounded to five decimals', () => {
        expect(serializeCrop(crop(1 / 3, 0, 0.000004, 0))).toBe('0.33333 0 0 0');
    });

    test.each([
        ['no side cut', crop(0, 0, 0, 0)],
        ['sides that round to nothing', crop(0.000004, -0.000004, 0, 0)],
    ])('%s is no crop', (_, value) => {
        expect(serializeCrop(value)).toBe('');
    });

    test.each([
        ['a side below -1000', crop(-1000.1, 0, 0, 0)],
        ['a side of 1', crop(-1, 0, 1, 0)],
        ['a side that rounds to 1', crop(-1, 0, 0.999996, 0)],
        ['nothing left across', crop(0.5, 0, 0.5, 0)],
        ['nothing left down', crop(0, 0.7, 0, 0.7)],
        ['less than 1/2001 left', crop(0.5, 0, 0.49951, 0)],
        ['a side that is no number', crop(Number.NaN, 0, 0, 0)],
    ])('%s is refused', (_, value) => {
        expect(serializeCrop(value)).toBeNull();
    });

    test.each([
        ['missing', undefined],
        ['empty', ''],
        ['a number', 0.1],
        ['no side cut', '0 0 0 0'],
        ['three numbers', '0.1 0 0'],
        ['five numbers', '0.1 0 0 0 0'],
        ['hexadecimal', '0x1 0 0 0'],
        ['an exponent', '1e-1 0 0 0'],
        ['a leading zero left out', '.1 0 0 0'],
        ['a trailing zero', '0.10 0 0 0'],
        ['six decimals', '0.123456 0 0 0'],
        ['a minus zero', '0.1 -0 0 0'],
        ['two spaces', '0.1  0 0'],
        ['a space at the end', '0.1 0 0 0 '],
        ['another separator', '0.1,0,0,0'],
        ['nothing left', '0.5 0 0.5 0'],
        ['a side below -1000', '-1001 0 0 0'],
        ['no numbers', 'NaN NaN NaN NaN'],
    ])('%s reads as no crop', (_, value) => {
        expect(parseCrop(value)).toBeNull();
    });
});

describe('where the whole picture lies on its frame', () => {
    test.each([
        ['inward', crop(0.5, 0.25, 0.25, 0.25), { x: -2, y: -0.5, width: 4, height: 2 }],
        ['outward', crop(-0.5, -1, -0.5, 0), { x: 0.25, y: 0.5, width: 0.5, height: 0.5 }],
        ['mixed', crop(-0.25, 0.5, 0.75, -0.5), { x: 0.5, y: -0.5, width: 2, height: 1 }],
    ])('%s crop', (_, value, placement) => {
        expect(cropPlacement(value)).toEqual(placement);
    });
});

test("a crop in CSS places the whole picture around its frame in percentages, past a page's max-width", () => {
    expect(cropCss(crop(0.25, 0, 0.25, -1))).toEqual({
        position: 'absolute',
        left: '-50%',
        top: '0%',
        width: '200%',
        height: '50%',
        maxWidth: 'none',
    });
});

const wide = { width: 400, height: 100 };
const tall = { width: 100, height: 400 };
test.each([
    ['a cropped picture', wide, { crop: '0.25 0 0.25 0', width: 200, height: 50 }, true],
    ['a picture in a box of another ratio', wide, { crop: '', width: 200, height: 52 }, true],
    ['a picture at its own ratio', wide, { crop: '', width: 200, height: 50 }, false],
    ['a wide picture with its height rounded', wide, { crop: '', width: 210, height: 53 }, false],
    ['a tall picture with its width rounded', tall, { crop: '', width: 13, height: 50 }, false],
])('%s has a shape to reset, or none', (_, picture, box, reshaped) => {
    expect(isReshaped(box, picture)).toBe(reshaped);
});

describe('the crop that draws a fit', () => {
    const square = { width: 200, height: 200 };

    test.each([
        ['cover cuts the sides of a wide picture', 'cover', wide, square, crop(0.375, 0, 0.375, 0)],
        ['cover cuts the top and bottom of a tall one', 'cover', tall, square, crop(0, 0.375, 0, 0.375)],
        ['contain leaves space above and below a wide picture', 'contain', wide, square, crop(0, -1.5, 0, -1.5)],
        ['contain leaves space beside a tall one', 'contain', tall, square, crop(-1.5, 0, -1.5, 0)],
        ["a picture of its box's aspect is whole", 'cover', square, { width: 50, height: 50 }, crop(0, 0, 0, 0)],
    ] as const)('%s', (_, fit, picture, box, expected) => {
        expect(fitCrop(fit, picture, box)).toEqual(expected);
    });

    test.each([
        ['a stretched picture', 'fill', wide, square],
        ['a picture whose size is not known', 'cover', {}, square],
        ['a box with no height', 'contain', wide, { width: 100, height: 0 }],
    ] as const)('%s has none', (_, fit, picture, box) => {
        expect(fitCrop(fit, picture, box)).toBeNull();
    });

    test.each(['contain', 'cover'] as const)('%s of a very long picture is still a crop that can be stored', (fit) => {
        const fitted = fitCrop(fit, { width: 100_000, height: 1 }, square);
        expect(fitted && serializeCrop(fitted)).toBe(fit === 'cover' ? '0.49975 0 0.49975 0' : '0 -1000 0 -1000');
    });
});
