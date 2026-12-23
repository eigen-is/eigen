import { describe, expect, test } from 'bun:test';
import type { FlipAxis } from '../../vector/image-flip';
import { flipImage } from '../../vector/image-flip';

type Picture = { angle: number; flipH: boolean; flipV: boolean };
const AXES: FlipAxis[] = ['horizontal', 'vertical'];
const PICTURES: Picture[] = [0, 30, 90, 200.5].flatMap((angle) =>
    [false, true].flatMap((flipH) => [false, true].map((flipV) => ({ angle, flipH, flipV }))),
);

// Where a point of the source lands around the middle of the box: mirrored first, then turned, as every surface draws.
function seen({ angle, flipH, flipV }: Picture, [px, py]: [number, number]): [number, number] {
    const x = flipH ? -px : px;
    const y = flipV ? -py : py;
    const turn = (angle * Math.PI) / 180;
    return [x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn)];
}

describe.each(AXES)('a %s flip', (axis) => {
    test.each(PICTURES)('mirrors what is seen of %o', (picture) => {
        const flipped = { ...picture, ...flipImage(picture, axis) };
        const points: [number, number][] = [
            [3, 1],
            [-2, 5],
        ];
        for (const point of points) {
            const [x, y] = seen(picture, point);
            const [mirroredX, mirroredY] = seen(flipped, point);
            expect(mirroredX).toBeCloseTo(axis === 'horizontal' ? -x : x);
            expect(mirroredY).toBeCloseTo(axis === 'vertical' ? -y : y);
        }
    });

    test.each(PICTURES)('twice gives %o back', (picture) => {
        const once = { ...picture, ...flipImage(picture, axis) };
        expect({ ...once, ...flipImage(once, axis) }).toEqual(picture);
    });
});

test('it changes its own flag and the angle, kept from 0 up to 360', () => {
    expect(flipImage({ angle: 30, flipH: false, flipV: true }, 'horizontal')).toEqual({ flipH: true, angle: 330 });
    expect(flipImage({ angle: 0, flipH: false, flipV: true }, 'vertical')).toEqual({ flipV: false, angle: 0 });
});
