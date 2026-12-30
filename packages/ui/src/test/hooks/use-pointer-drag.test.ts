import { afterEach, expect, test } from 'bun:test';
import { DRAG_THRESHOLD_PX } from '@workspace/lib/constants/drag';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { usePointerDrag } = await import('../../hooks/use-pointer-drag');

let unmount = async () => {};
afterEach(() => unmount());

const down = (init: PointerEventInit = {}) =>
    new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 1, clientX: 0, clientY: 0, ...init });

// Presses a target that starts a drag with `threshold` and returns what the caller heard, in order.
async function press(threshold?: number, event = down()) {
    const heard: string[] = [];
    function Harness() {
        const startDrag = usePointerDrag();
        return createElement('div', {
            id: 'target',
            onPointerDown: (e: React.PointerEvent) =>
                startDrag(e, {
                    threshold,
                    move: (at) => heard.push(`move ${at.clientX}${at.shiftKey ? ' Shift' : ''}`),
                    end: (landed) => heard.push(landed ? 'land' : 'drop'),
                }),
        });
    }
    ({ unmount } = await renderInDocument(createElement(Harness)));
    const target = document.getElementById('target');
    if (!target) throw new Error('no target');
    await act(async () => {
        target.dispatchEvent(event);
    });
    return heard;
}

const moveTo = (clientX: number) =>
    act(async () => {
        document.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX, clientY: 0 }));
    });
const release = () =>
    act(async () => {
        document.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }));
    });

test('a press that stays under the default threshold ends as a click', async () => {
    const heard = await press();
    await moveTo(DRAG_THRESHOLD_PX - 1);
    await release();
    expect(heard).toEqual(['land']);
});

test('a press past the threshold moves and ends', async () => {
    const heard = await press();
    await moveTo(DRAG_THRESHOLD_PX - 1);
    await moveTo(DRAG_THRESHOLD_PX);
    await moveTo(DRAG_THRESHOLD_PX + 3);
    await release();
    expect(heard).toEqual([`move ${DRAG_THRESHOLD_PX}`, `move ${DRAG_THRESHOLD_PX + 3}`, 'land']);
});

test('a zero threshold is live from the first move', async () => {
    const heard = await press(0);
    await moveTo(1);
    await release();
    expect(heard).toEqual(['move 1', 'land']);
});

// Ctrl and Cmd don't, since they are part of a shortcut.
test('Shift moves again where the pointer rests, once the drag is live and until it ends', async () => {
    const heard = await press();
    const key = (type: string, name: string, shiftKey = false) =>
        act(async () => document.dispatchEvent(new KeyboardEvent(type, { key: name, shiftKey })));
    await key('keydown', 'Shift', true);
    await key('keyup', 'Shift');
    await moveTo(20);
    await key('keydown', 'Shift', true);
    await key('keyup', 'Shift');
    await key('keydown', 'Control');
    await release();
    await key('keydown', 'Shift', true);
    expect(heard).toEqual(['move 20', 'move 20 Shift', 'move 20', 'land']);
});

test('Escape cancels, and the release after it ends nothing', async () => {
    const heard = await press();
    await moveTo(20);
    await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await release();
    expect(heard).toEqual(['move 20', 'drop']);
});

test('an Escape already held at the press and let go during the drag cancels nothing', async () => {
    const heard = await press();
    await moveTo(20);
    await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true }));
    });
    await release();
    expect(heard).toEqual(['move 20', 'land']);
});

test('a window that loses the focus before the pointer travelled is no click', async () => {
    const heard = await press();
    await act(async () => window.dispatchEvent(new Event('blur')));
    await release();
    expect(heard).toEqual(['drop']);
});

test('a window that loses the focus ends the drag, and the release after it ends nothing', async () => {
    const heard = await press();
    await moveTo(20);
    await act(async () => window.dispatchEvent(new Event('blur')));
    await moveTo(40);
    await release();
    expect(heard).toEqual(['move 20', 'land']);
});

test('a cancelled pointer after travel cancels and never ends', async () => {
    const heard = await press();
    await moveTo(20);
    await act(async () => {
        document.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1 }));
    });
    await release();
    expect(heard).toEqual(['move 20', 'drop']);
});

// An open menu closes on a press the document hears, and a surface under the target leaves a prevented one alone.
test('a press goes on to the document, prevented', async () => {
    const prevented: boolean[] = [];
    const listen = (e: Event) => prevented.push(e.defaultPrevented);
    document.addEventListener('pointerdown', listen);
    await press();
    document.removeEventListener('pointerdown', listen);
    expect(prevented).toEqual([true]);
});

test('a right button starts nothing and is left to the page', async () => {
    const event = down({ button: 2 });
    const heard = await press(0, event);
    await moveTo(20);
    await release();
    expect(heard).toEqual([]);
    expect(event.defaultPrevented).toBe(false);
});

test('a second pointer neither moves nor ends the drag, nor starts one of its own', async () => {
    const heard = await press(0);
    await act(async () => {
        document.getElementById('target')?.dispatchEvent(down({ pointerId: 2 }));
        document.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, clientX: 50 }));
        document.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2 }));
    });
    await moveTo(20);
    await release();
    expect(heard).toEqual(['move 20', 'land']);
});

test('an unmount during a drag cancels it once, and one after it cancels nothing', async () => {
    const heard = await press();
    await moveTo(20);
    await unmount();
    await release();
    expect(heard).toEqual(['move 20', 'drop']);

    const ended = await press();
    await release();
    await unmount();
    unmount = async () => {};
    expect(ended).toEqual(['land']);
});
