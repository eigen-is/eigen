// The right end of a document's bar reads the same in every app: the bell stands just left of Share, or of the eye for
// someone who may only read. A document renamed from here, such as a chat, says Rename, on a phone in its menu.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '../../../happy-dom';
import { renderInDocument } from '../../../render-in-document';

const window = installHappyDom();

const watch = { direct: false, label: 'Watch', isPending: false, toggle: () => {} };
const realDrive = { ...(await import('@workspace/lib/drive')) };
mock.module('@workspace/lib/drive', () => ({ ...realDrive, useWatchToggle: () => watch }));
afterAll(() => {
    mock.module('@workspace/lib/drive', () => realDrive);
});

const { act, createElement } = await import('react');
const { DocumentShareCluster } = await import('../../../../components/layout/toolbar/document-share-cluster');

let unmount = async () => {};
afterEach(() => unmount());

test.each([
    ['may edit', true, 'Share'],
    ['may only read', false, 'You can view this document'],
])('the bell stands just left of the last icon for someone who %s', async (_, canWrite, last) => {
    ({ unmount } = await renderInDocument(
        createElement(DocumentShareCluster, {
            canWrite,
            onAccessDialogOpen: () => {},
            onToggleActivity: () => {},
            onToggleComments: () => {},
            watchTarget: { ownerId: 'owner-1', mountId: 'default', pathId: 'plan' },
        }),
    ));
    const names = [...document.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'));
    expect(names).toEqual(['Activity', 'Comments', 'Watch', last]);
});

test.each([
    ['a wide screen', 1440],
    ['a phone', 390],
])('the pencil says Rename on %s', async (_, width) => {
    window.happyDOM.setViewport({ width });
    const onRename = mock(() => {});
    ({ unmount } = await renderInDocument(
        createElement(DocumentShareCluster, { canWrite: true, onAccessDialogOpen: () => {}, onRename }),
    ));
    const kebab = document.querySelector('[aria-haspopup="menu"]');
    await act(async () => {
        kebab?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    const rename = [...document.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find(
        (control) => (control.getAttribute('aria-label') ?? control.textContent) === 'Rename',
    );
    await act(async () => rename?.click());
    expect(onRename).toHaveBeenCalledTimes(1);
});
