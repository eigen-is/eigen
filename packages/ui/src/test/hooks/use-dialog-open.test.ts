import { describe, expect, test } from 'bun:test';
import { installHappyDom } from '../happy-dom';
import { nextTask } from '../pointer-press';

installHappyDom();

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { useDialogOpen, useMenuOpen } = await import('../../hooks/use-dialog-open');

function mount(useOpen = useDialogOpen) {
    let latest: boolean | null = null;
    function Harness() {
        latest = useOpen();
        return null;
    }
    const root = createRoot(document.createElement('div'));
    act(() => root.render(createElement(Harness)));
    return {
        get open() {
            if (latest === null) throw new Error('hook has not rendered');
            return latest;
        },
        unmount: () => act(() => root.unmount()),
    };
}

describe('useDialogOpen', () => {
    test('follows a dialog through open, exit animation and removal', async () => {
        const h = mount();
        expect(h.open).toBe(false);

        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('data-state', 'open');
        document.body.appendChild(dialog);
        await nextTask();
        expect(h.open).toBe(true);

        dialog.setAttribute('data-state', 'closed');
        await nextTask();
        expect(h.open).toBe(false);

        dialog.remove();
        await nextTask();
        expect(h.open).toBe(false);
        h.unmount();
    });

    test('an alert dialog nested deep in the tree counts, and reads true on first render', async () => {
        const wrapper = document.createElement('div');
        wrapper.innerHTML = '<section><div role="alertdialog"></div></section>';
        document.body.appendChild(wrapper);
        const h = mount();
        expect(h.open).toBe(true);

        wrapper.remove();
        await nextTask();
        expect(h.open).toBe(false);
        h.unmount();
    });
});

describe('useMenuOpen', () => {
    test("an open select's listbox counts as a menu, and a closing one does not", async () => {
        const h = mount(useMenuOpen);
        const listbox = document.createElement('div');
        listbox.setAttribute('role', 'listbox');
        listbox.setAttribute('data-state', 'open');
        document.body.appendChild(listbox);
        await nextTask();
        expect(h.open).toBe(true);

        listbox.setAttribute('data-state', 'closed');
        await nextTask();
        expect(h.open).toBe(false);
        listbox.remove();
        h.unmount();
    });
});
