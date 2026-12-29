// A resize shows the box's size below it while the grip is held, in the host's units unless the host words it. Every
// gesture ends once for the host, however it ends, so a host's preview never sticks.
import { afterEach, expect, test } from 'bun:test';
import type { Box } from '@workspace/lib/vector';
import type { ObjectTransformProps } from '@workspace/ui/components/transform/object-transform';
import { pointer } from '@workspace/ui/test/crop-gestures';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { ObjectTransform } = await import('../../../components/transform/object-transform');

let unmount = async () => {};
afterEach(() => unmount());

const BOX: Box = { x: 0, y: 0, width: 300.4, height: 150.6, angle: 0 };

async function pressGrip(props: { formatSize?: (box: Box) => string } = {}) {
    ({ unmount } = await renderInDocument(
        createElement(ObjectTransform, {
            box: BOX,
            boxToStyle: () => ({}),
            screenDeltaToScene: (dx: number, dy: number) => ({ dx, dy }),
            showRotate: false,
            onTransform: () => {},
            onCommit: () => {},
            onGestureEnd: () => {},
            ...props,
        }),
    ));
    const grip = document.querySelector('.eigen-selection-handle');
    if (!grip) throw new Error('no grip');
    await act(async () => {
        grip.dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 1, button: 0 }),
        );
    });
    return document.querySelector('.top-full')?.textContent;
}

test('a resize shows the size rounded in the host units', async () => {
    expect(await pressGrip()).toBe('300 × 151');
});

test('a host that words the size shows its words', async () => {
    expect(await pressGrip({ formatSize: ({ width, height }) => `${width} by ${height}` })).toBe('300.4 by 150.6');
});

// Presses a grip, ends the gesture with `end`, and returns what the host heard, in order.
async function gesture(grip: 'resize' | 'rotate', end: () => void, button = 0) {
    const heard: string[] = [];
    ({ unmount } = await renderInDocument(
        createElement(ObjectTransform, {
            box: BOX,
            boxToStyle: () => ({}),
            screenDeltaToScene: (dx: number, dy: number) => ({ dx, dy }),
            showRotate: true,
            onTransform: () => heard.push('transform'),
            onCommit: () => heard.push('commit'),
            onGestureEnd: () => heard.push('end'),
        }),
    ));
    const target = document.querySelector(grip === 'resize' ? '.eigen-selection-handle' : '.cursor-grab');
    if (!target) throw new Error('no grip');
    await act(async () => {
        target.dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 1, button }),
        );
    });
    await act(async () => end());
    return heard;
}

const move = () => document.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 40, clientY: 30 }));
const release = () => document.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 40, clientY: 30 }));

test.each(['resize', 'rotate'] as const)('a %s that commits ends once, after its commit', async (grip) => {
    const heard = await gesture(grip, () => {
        move();
        release();
        release();
    });
    expect(heard).toEqual(['transform', 'transform', 'commit', 'end']);
});

const CANCELS = {
    Escape: () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })),
    'a cancelled pointer': () => document.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1 })),
};

test.each([
    ['resize', 'Escape'],
    ['resize', 'a cancelled pointer'],
    ['rotate', 'Escape'],
    ['rotate', 'a cancelled pointer'],
] as const)('a %s that ends with %s ends once, with no commit', async (grip, cancel) => {
    const heard = await gesture(grip, () => {
        move();
        CANCELS[cancel]();
        release();
    });
    expect(heard).toEqual(['transform', 'transform', 'end']);
});

test.each(['resize', 'rotate'] as const)('a right-click on a %s grip is left to the host', async (grip) => {
    expect(await gesture(grip, move, 2)).toEqual([]);
});

test('a press without a move ends once, with no commit', async () => {
    expect(await gesture('resize', release)).toEqual(['transform', 'end']);
});

test.each(['resize', 'rotate'] as const)(
    'a window that loses the focus commits a %s, and the release after it commits nothing',
    async (grip) => {
        const heard = await gesture(grip, () => {
            move();
            window.dispatchEvent(new Event('blur'));
            move();
            release();
        });
        expect(heard).toEqual(['transform', 'transform', 'commit', 'end']);
    },
);

// Presses a grip of a 200 by 100 box at `from`, 0 0 by default, and returns the last box the host heard of.
async function hold(selector: string, index: number, props: Partial<ObjectTransformProps> = {}, from = { x: 0, y: 0 }) {
    const box = { x: 0, y: 0, width: 200, height: 100, angle: 0 };
    const heard = { last: box };
    ({ unmount } = await renderInDocument(
        createElement(ObjectTransform, {
            box,
            boxToStyle: () => ({}),
            screenDeltaToScene: (dx: number, dy: number) => ({ dx, dy }),
            showRotate: true,
            onTransform: (next: Box) => {
                heard.last = next;
            },
            onCommit: () => {},
            onGestureEnd: () => {},
            ...props,
        }),
    ));
    const target = document.querySelectorAll(selector)[index];
    await pointer('pointerdown', target, from.x, from.y);
    return heard;
}

const press = (type: 'keydown' | 'keyup', key: string, held: KeyboardEventInit = {}) =>
    act(async () => {
        document.dispatchEvent(new KeyboardEvent(type, { key, ...held }));
    });

test('Shift and Alt reshape a resize while the pointer rests, and their release puts it back', async () => {
    const southEast = 3;
    const heard = await hold('.eigen-selection-handle', southEast);
    await pointer('pointermove', document, 100, 0);
    const free = { x: 0, y: 0, width: 300, height: 100, angle: 0 };
    expect(heard.last).toEqual(free);
    await press('keydown', 'Shift', { shiftKey: true });
    expect(heard.last).toEqual({ ...free, height: 150 });
    await press('keyup', 'Shift');
    expect(heard.last).toEqual(free);
    await press('keydown', 'Alt', { altKey: true });
    expect(heard.last).toEqual({ ...free, x: -100, width: 400 });
    await press('keyup', 'Alt');
    expect(heard.last).toEqual(free);
});

// happy-dom lays nothing out, so the pivot is 0 0.
test('Shift snaps a turn while the pointer rests, and its release lets go', async () => {
    const heard = await hold('.cursor-grab', 0, {}, { x: 0, y: -10 });
    await pointer('pointermove', document, 10, 1);
    const turned = heard.last.angle;
    expect(turned).toBeCloseTo(95.71, 2);
    await press('keydown', 'Shift', { shiftKey: true });
    expect(heard.last.angle).toBe(90);
    await press('keyup', 'Shift');
    expect(heard.last.angle).toBe(turned);
});

test('a snap that makes a box too small keeps the edge opposite the grip where it is', async () => {
    const west = 6;
    const heard = await hold('.eigen-selection-handle', west, {
        minSize: 20,
        snapBox: (box) => ({ ...box, x: box.x + 8, width: box.width - 8 }),
    });
    await pointer('pointermove', document, 175, 0);
    expect(heard.last).toMatchObject({ x: 180, width: 20 });
});

test('a gesture whose chrome unmounts mid-drag ends once', async () => {
    const heard = await gesture('resize', move);
    await unmount();
    unmount = async () => {};
    expect(heard).toEqual(['transform', 'transform', 'end']);
});
