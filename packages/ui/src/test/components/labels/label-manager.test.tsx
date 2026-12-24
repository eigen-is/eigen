// A label in the sidebar has a pencil that names it, such as Edit label Urgent. A mouse user sees it on hover only, at
// 80% and at 100% under the pointer, and Tab reaches and shows it. Contacts dropped on a label are handed on with it.
import { afterAll, expect, mock, test } from 'bun:test';
import { EIGEN_DRAG_TYPE } from '../../../hooks/use-list-drag';
import { installHappyDom } from '../../happy-dom';
import { expectKeyboardReveal } from '../../hover-reveal';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const mutation = { mutateAsync: async () => {} };
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realContacts = { ...(await import('@workspace/lib/contacts')) };
mock.module('@workspace/lib/contacts', () => ({
    ...realContacts,
    useAddLabel: () => mutation,
    useUpdateLabel: () => mutation,
    useDeleteLabel: () => mutation,
}));
afterAll(() => {
    mock.module('@workspace/lib/contacts', () => realContacts);
});

const { act, createElement } = await import('react');
const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { LabelManager } = await import('../../../components/labels/label-manager');

const onItemDrop = mock((_itemIds: string[], _labelId: string) => {});

async function renderLabels() {
    const router = createRouter({
        routeTree: createRootRoute({
            component: () =>
                createElement(LabelManager, {
                    labels: [{ id: 'l1', name: 'Urgent', color: '#ef4444' }],
                    onItemDrop,
                }),
        }),
        history: createMemoryHistory(),
    });
    await router.load();
    const { unmount } = await renderInDocument(createElement(RouterProvider, { router }));
    const button = document.querySelector<HTMLButtonElement>('button[aria-label="Edit label Urgent"]');
    if (!button?.parentElement) throw new Error('the label has no pencil');
    return { router, button, wrapper: button.parentElement, unmount };
}

test('the pencil shows on hover only, and Tab reaches and shows it', async () => {
    const { button, wrapper, unmount } = await renderLabels();
    expectKeyboardReveal(button);
    const classes = wrapper.className.split(' ');
    expect(classes).toContain('group-hover:opacity-80');
    expect(classes).toContain('pointer-coarse:opacity-80');
    expect(classes).not.toContain('group-hover:opacity-100');
    expect(classes).not.toContain('pointer-coarse:opacity-100');
    await unmount();
});

// The row is a link, which also closes a phone's sidebar, so the pencil may not stand in it.
test("the pencil opens the label's dialog and leaves the page where it is", async () => {
    const { router, button, unmount } = await renderLabels();
    await act(async () => button.click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Edit label');
    expect(router.state.location.pathname).toBe('/');
    expect(button.closest('a')).toBeNull();
    await unmount();
});

test('contacts dropped on a label are handed on with it, and dropped mail is not', async () => {
    const { unmount } = await renderLabels();
    const row = document.querySelector('a[href="/label/l1"]');
    if (!row) throw new Error('the label links to no list');
    for (const [type, id] of [
        ['email', 'm1'],
        ['contact', 'c1'],
    ]) {
        const getData = (format: string) => (format === EIGEN_DRAG_TYPE ? JSON.stringify({ type, ids: [id] }) : '');
        const drop = Object.assign(new Event('drop', { bubbles: true }), { dataTransfer: { getData } });
        await act(async () => row.dispatchEvent(drop));
    }
    expect(onItemDrop.mock.calls).toEqual([[['c1'], 'l1']]);
    await unmount();
});
