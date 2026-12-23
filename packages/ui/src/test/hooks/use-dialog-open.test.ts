import { describe, expect, spyOn, test } from 'bun:test';
import { installHappyDom } from '../happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { useDialogOpen, useMenuOpen } = await import('../../hooks/use-dialog-open');

// happy-dom delivers mutation records on a later task, like the browser.
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

function mount(useOpen = useDialogOpen) {
    const answers: boolean[] = [];
    function Harness() {
        answers.push(useOpen());
        return null;
    }
    const root = createRoot(document.createElement('div'));
    const render = () => act(() => root.render(createElement(Harness)));
    render();
    return {
        // Every render's answer, the first one's too.
        answers,
        render,
        get open() {
            return answers.at(-1);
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
        await settle();
        expect(h.open).toBe(true);

        dialog.setAttribute('data-state', 'closed');
        await settle();
        expect(h.open).toBe(false);

        dialog.remove();
        await settle();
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
        await settle();
        expect(h.open).toBe(false);
        h.unmount();
    });

    test('a page left with a dialog open does not answer for the next one', async () => {
        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        document.body.appendChild(dialog);
        const left = mount();
        expect(left.open).toBe(true);
        left.unmount();
        dialog.remove();

        const h = mount();
        expect(h.answers).not.toContain(true);
        document.body.appendChild(dialog);
        await settle();
        expect(h.open).toBe(true);

        dialog.remove();
        await settle();
        expect(h.open).toBe(false);
        h.unmount();
    });

    test('a second reader that mounts under an open dialog reads true at once', async () => {
        const first = mount();
        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        document.body.appendChild(dialog);
        await settle();

        const second = mount();
        expect(second.answers).not.toContain(false);
        dialog.remove();
        await settle();
        expect(first.open).toBe(false);
        expect(second.open).toBe(false);
        first.unmount();
        second.unmount();
    });

    test('a render does not search the page', () => {
        const h = mount();
        const search = spyOn(document, 'querySelector');
        h.render();
        expect(h.answers.length).toBeGreaterThan(1);
        expect(search).not.toHaveBeenCalled();
        search.mockRestore();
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
        await settle();
        expect(h.open).toBe(true);

        listbox.setAttribute('data-state', 'closed');
        await settle();
        expect(h.open).toBe(false);
        listbox.remove();
        h.unmount();
    });
});
