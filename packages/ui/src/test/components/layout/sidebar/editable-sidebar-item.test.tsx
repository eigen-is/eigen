// A sidebar row that can be edited, such as a label or a mail folder, shows its item with a pencil beside it, which
// opens the edit. The condensed rail has no room for it, so it shows the item alone.
import { afterEach, expect, test } from 'bun:test';
import { installHappyDom } from '../../../happy-dom';
import { renderInDocument } from '../../../render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { EditableSidebarItem } = await import('../../../../components/layout/sidebar/editable-sidebar-item');

let unmount = async () => {};
afterEach(() => unmount());

async function render(condensed: boolean, onEdit = () => {}) {
    const item = createElement('span', { id: 'item' }, 'Projects');
    ({ unmount } = await renderInDocument(
        createElement(EditableSidebarItem, { editLabel: 'Edit folder', onEdit, condensed, children: item }),
    ));
}

test('the pencil beside the item opens the edit', async () => {
    let edits = 0;
    await render(false, () => edits++);
    const pencil = document.querySelector<HTMLButtonElement>('button[aria-label="Edit folder"]');
    expect(document.getElementById('item')?.textContent).toBe('Projects');
    await act(async () => pencil?.click());
    expect(edits).toBe(1);
});

test('the condensed rail shows the item without a pencil', async () => {
    await render(true);
    expect(document.getElementById('item')?.textContent).toBe('Projects');
    expect(document.querySelector('button')).toBeNull();
});
