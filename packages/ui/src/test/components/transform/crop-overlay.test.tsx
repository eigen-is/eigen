// The crop overlay reports what a drag of a handle or of the picture does, counted from the draft the drag began with,
// and ends each gesture once however it ends. It draws the whole picture around the frame, mirrored if it is flipped.
import { afterEach, expect, test } from 'bun:test';
import type { CropChange, CropDraft } from '@workspace/lib/vector';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

const window = installHappyDom();

const { act, createElement } = await import('react');
const { CropOverlay } = await import('../../../components/transform/crop-overlay');
// happy-dom has no pointer capture.
Object.defineProperty(window.HTMLElement.prototype, 'setPointerCapture', { configurable: true, value: () => {} });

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

const photo = () => document.querySelector('[data-crop-overlay]');
const fire = (type: string, target: EventTarget | null, clientX = 0, button = 0) =>
    act(async () => {
        target?.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX, button }));
    });

test('a drag of the picture reports its move in scene units, then commits and ends once', async () => {
    const { heard, starts } = await render();
    await fire('pointerdown', photo());
    await fire('pointermove', document, 80);
    await fire('pointerup', document, 80);
    await fire('pointerup', document, 80);
    expect(heard).toEqual([{ kind: 'photo', dx: 40, dy: 0 }, 'commit', 'end']);
    expect(starts).toEqual([START]);
});

test('a dragged picture snaps flush to the frame within the same distance on screen at any zoom', async () => {
    const { heard } = await render();
    await fire('pointerdown', photo());
    await fire('pointermove', document, 193);
    await fire('pointermove', document, 190);
    expect(heard).toEqual([
        { kind: 'photo', dx: 100, dy: 0 },
        { kind: 'photo', dx: 95, dy: 0 },
    ]);
});

test.each([
    ['a press that never moved', () => fire('pointerup', document)],
    ['an unmount', () => unmount()],
])('%s ends the drag of the picture with no commit', async (_, end) => {
    const { heard } = await render();
    await fire('pointerdown', photo());
    await end();
    expect(heard).toEqual(['end']);
});

test('Escape ends the drag of the picture and goes no further', async () => {
    const { heard } = await render();
    await fire('pointerdown', photo());
    await fire('pointermove', document, 80);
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

test('a right-click is left to the host', async () => {
    const { heard } = await render();
    let reached = false;
    const listen = () => {
        reached = true;
    };
    document.addEventListener('pointerdown', listen);
    await fire('pointerdown', photo(), 0, 2);
    document.removeEventListener('pointerdown', listen);
    expect(reached).toBe(true);
    expect(heard).toEqual([]);
});

test('a handle snaps to the edge of the picture', async () => {
    const { heard } = await render();
    const west = document.querySelectorAll('.eigen-crop-handle')[6];
    await fire('pointerdown', west);
    await fire('pointermove', document, -194);
    expect(heard.at(-1)).toEqual({ kind: 'frame', next: { x: -100, y: 0, width: 300, height: 100, angle: 0 } });
});

test('the picture lies around the frame, mirrored about its middle', async () => {
    await render({ flipH: true, flipV: false });
    const box = document.querySelector('img')?.parentElement;
    expect([box?.style.left, box?.style.top, box?.style.width, box?.style.height]).toEqual([
        '-50%',
        '0%',
        '200%',
        '100%',
    ]);
    expect(box?.parentElement?.style.transform).toBe('scale(-1, 1)');
});

test('the faded picture leaves the frame open, for the host to draw', async () => {
    await render();
    expect(document.querySelector('img')?.style.clipPath).toBe(
        'polygon(evenodd, 0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%, 25% 0%, 75% 0%, 75% 100%, 25% 100%, 25% 0%)',
    );
});
