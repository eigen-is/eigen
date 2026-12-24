// The crop overlay reports what a drag of a handle, a zoom grip or the picture does, counted from the draft the drag
// began with, and ends each gesture once however it ends. It draws the whole picture around the frame, mirrored if it is
// flipped.
import { afterEach, expect, test } from 'bun:test';
import type { CropChange, CropDraft } from '@workspace/lib/vector';
import { cropHandle, cropOverlay, drag, pointer, zoomGrip } from '../../crop-gestures';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { CropOverlay } = await import('../../../components/transform/crop-overlay');
let unmount = async () => {};
afterEach(() => unmount());

// The whole picture is 400 × 100, from 100 left of the frame to 100 right of it.
const START: CropDraft = {
    frame: { x: 0, y: 0, width: 200, height: 100, angle: 0 },
    crop: { l: 0.25, t: 0, r: 0.25, b: 0 },
};

async function render(flips = { flipH: false, flipV: false }) {
    const heard: (string | CropChange)[] = [];
    const starts: CropDraft[] = [];
    const rendered = await renderInDocument(
        createElement(CropOverlay, {
            ...START,
            ...flips,
            src: '/cat.png',
            boxToStyle: () => ({}),
            screenDeltaToScene: (dx: number, dy: number) => ({ dx: dx / 2, dy: dy / 2 }),
            onTransform: (change: CropChange, start: CropDraft) => {
                heard.push(change);
                starts.push(start);
            },
            onCommit: () => heard.push('commit'),
            onGestureEnd: () => heard.push('end'),
        }),
    );
    unmount = rendered.unmount;
    return { heard, starts };
}

test('a drag of the picture reports its move in scene units, then commits and ends once', async () => {
    const { heard, starts } = await render();
    await pointer('pointerdown', cropOverlay());
    await pointer('pointermove', document, 80);
    await pointer('pointerup', document, 80);
    await pointer('pointerup', document, 80);
    expect(heard).toEqual([{ kind: 'photo', dx: 40, dy: 0 }, 'commit', 'end']);
    expect(starts).toEqual([START]);
});

test('a dragged picture snaps flush to the frame within the same distance on screen at any zoom', async () => {
    const { heard } = await render();
    await pointer('pointerdown', cropOverlay());
    await pointer('pointermove', document, 193);
    await pointer('pointermove', document, 190);
    expect(heard).toEqual([
        { kind: 'photo', dx: 100, dy: 0 },
        { kind: 'photo', dx: 95, dy: 0 },
    ]);
});

test.each([
    ['the picture', cropOverlay, []],
    ['a zoom grip', () => zoomGrip('se'), [{ kind: 'photo', dx: 0, dy: 0, scale: 1 }]],
] as const)('a press on %s that never moved ends with no commit', async (_, target, reported) => {
    const { heard } = await render();
    await pointer('pointerdown', target());
    await pointer('pointerup', document);
    expect(heard).toEqual([...reported, 'end']);
});

test('Escape ends the drag of the picture and goes no further', async () => {
    const { heard } = await render();
    await pointer('pointerdown', cropOverlay());
    await pointer('pointermove', document, 80);
    let reached = false;
    const listen = () => {
        reached = true;
    };
    document.addEventListener('keydown', listen);
    await act(async () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    document.removeEventListener('keydown', listen);
    expect(heard).toEqual([{ kind: 'photo', dx: 40, dy: 0 }, 'end']);
    expect(reached).toBe(false);
});

// What a press on a grip reports before it moves.
const UNMOVED: CropChange = { kind: 'photo', dx: 0, dy: 0, scale: 1 };

test('a zoom reports how the whole picture grew from its other corner, then commits and ends once', async () => {
    const { heard, starts } = await render();
    await drag(zoomGrip('se'), 200, 0);
    await pointer('pointerup', document, 200);
    expect(heard).toEqual([UNMOVED, { kind: 'photo', dx: 50, dy: 12.5, scale: 1.25 }, 'commit', 'end']);
    expect(starts).toEqual([START, START]);
});

test('a zoom snaps flush to the frame within the same distance on screen as a drag', async () => {
    const { heard } = await render();
    await drag(zoomGrip('se'), -193, 0, false);
    await pointer('pointermove', document, -190);
    expect(heard).toEqual([
        UNMOVED,
        { kind: 'photo', dx: expect.closeTo(-50, 8), dy: expect.closeTo(-12.5, 8), scale: 0.75 },
        { kind: 'photo', dx: -47.5, dy: -11.875, scale: 0.7625 },
    ]);
});

test('Escape ends a zoom with the picture as it was and no commit', async () => {
    const { heard } = await render();
    await drag(zoomGrip('se'), 200, 0, false);
    await act(async () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await pointer('pointerup', document, 200);
    expect(heard.slice(2)).toEqual([UNMOVED, 'end']);
});

const TARGETS: [string, () => Element | null][] = [
    ['the picture', cropOverlay],
    ['a zoom grip', () => zoomGrip('se')],
    ['a handle', () => cropHandle('e')],
];

test.each(TARGETS)('a second finger starts nothing during a drag of %s, and can once it ended', async (_, target) => {
    const { heard } = await render();
    await drag(target(), 80, 0, false);
    const during = [...heard];
    for (const [, other] of TARGETS) {
        await pointer('pointerdown', other(), 0, 0, { pointerId: 2 });
        await pointer('pointermove', document, 40, 0, { pointerId: 2 });
        await pointer('pointerup', document, 40, 0, { pointerId: 2 });
    }
    expect(heard).toEqual(during);
    await pointer('pointerup', document, 80);
    expect(heard).toEqual([...during, 'commit', 'end']);
    for (const [, other] of TARGETS) await drag(other(), 80, 0);
    expect(heard.filter((entry) => entry === 'end')).toHaveLength(4);
});

test.each(TARGETS)('an unmount during a drag of %s ends it once, with no commit', async (_, target) => {
    const { heard } = await render();
    await drag(target(), 80, 0, false);
    await unmount();
    unmount = async () => {};
    expect(heard.filter((entry) => typeof entry === 'string')).toEqual(['end']);
});

test('the ring has a grip on each corner alone, under the black handles, and shows no size', async () => {
    await render();
    await pointer('pointerdown', zoomGrip('se'));
    expect(document.querySelectorAll('.eigen-selection-handle').length).toBe(4);
    expect(document.querySelectorAll('.top-full').length).toBe(0);
    const order = [...document.querySelectorAll('.eigen-selection-handle, .eigen-crop-handle')];
    expect(order.map((el) => el.classList.contains('eigen-crop-handle')).indexOf(true)).toBe(4);
});

test('a right-click is left to the host', async () => {
    const { heard } = await render();
    let reached = false;
    const listen = () => {
        reached = true;
    };
    document.addEventListener('pointerdown', listen);
    await pointer('pointerdown', cropOverlay(), 0, 0, { button: 2 });
    document.removeEventListener('pointerdown', listen);
    expect(reached).toBe(true);
    expect(heard).toEqual([]);
});

// The size is the picture's own inline style: a page's `img { height: auto }`, as a doc has, beats a class, and would
// draw a stretched picture beside the part in the frame.
test('the picture lies around the frame at its stretched size, mirrored about its middle', async () => {
    await render({ flipH: true, flipV: false });
    const img = document.querySelector('img');
    expect([img?.style.left, img?.style.top, img?.style.width, img?.style.height]).toEqual([
        '-50%',
        '0%',
        '200%',
        '100%',
    ]);
    expect(img?.parentElement?.style.transform).toBe('scale(-1, 1)');
});

test('the faded picture leaves the frame open, for the host to draw', async () => {
    await render();
    expect(document.querySelector('img')?.style.clipPath).toBe(
        'polygon(evenodd, 0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%, 25% 0%, 75% 0%, 75% 100%, 25% 100%, 25% 0%)',
    );
});
