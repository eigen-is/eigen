import { describe, expect, test } from 'bun:test';
import { installHappyDom } from '../happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { useListDropTarget } = await import('../../hooks/use-list-drop-target');
const { EIGEN_DRAG_TYPE } = await import('../../hooks/use-list-drag');

// A sidebar row: the target wraps a link that holds an icon and a label, as a mailbox in Mail does.
function mount() {
    const dropped: string[][] = [];
    function Target() {
        const { isOver, getDropProps } = useListDropTarget({
            acceptTypes: ['email'],
            onDrop: (data) => dropped.push(data.ids),
        });
        return createElement(
            'div',
            { ...getDropProps(), 'data-over': String(isOver) },
            createElement('a', null, createElement('svg'), createElement('span', null, 'Archive')),
        );
    }
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => root.render(createElement(Target)));
    const query = (selector: string) => {
        const element = container.querySelector(selector);
        if (!element) throw new Error(`no ${selector}`);
        return element;
    };
    const fire = (selector: string, type: string, payload = { type: 'email', ids: ['m1'] }) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.setData(EIGEN_DRAG_TYPE, JSON.stringify(payload));
        // happy-dom's DragEvent drops the dataTransfer its init passes.
        const event = new DragEvent(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
        act(() => {
            query(selector).dispatchEvent(event);
        });
    };
    return {
        dropped,
        fire,
        isOver: () => query('div').getAttribute('data-over') === 'true',
        unmount: () => {
            act(() => root.unmount());
            container.remove();
        },
    };
}

describe('useListDropTarget', () => {
    test('stays lit while the drag moves over the link, its icon and its label, and goes out when it leaves', () => {
        const h = mount();
        h.fire('a', 'dragenter');
        expect(h.isOver()).toBe(true);
        h.fire('svg', 'dragenter');
        h.fire('a', 'dragleave');
        expect(h.isOver()).toBe(true);
        h.fire('span', 'dragenter');
        h.fire('svg', 'dragleave');
        expect(h.isOver()).toBe(true);
        h.fire('span', 'dragleave');
        expect(h.isOver()).toBe(false);
        h.unmount();
    });

    test('a drop on the label hands over the ids and goes out', () => {
        const h = mount();
        h.fire('a', 'dragenter');
        h.fire('span', 'dragenter');
        h.fire('a', 'dragleave');
        h.fire('span', 'drop');
        expect(h.dropped).toEqual([['m1']]);
        expect(h.isOver()).toBe(false);
        h.unmount();
    });

    test('a drop of a type it does not accept hands over nothing', () => {
        const h = mount();
        h.fire('span', 'drop', { type: 'person', ids: ['p1'] });
        expect(h.dropped).toEqual([]);
        h.unmount();
    });
});
