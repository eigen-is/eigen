// On a phone the bar above a Drive listing ends with a + that creates what the view can: at once where that is one kind,
// as in Docs, and through a menu where it is more. A computer has the sidebar's button in view, so its bar has none.
import { afterAll, expect, mock, test } from 'bun:test';
import { present } from '@workspace/lib/test/present';
import type { CreateCallbacks } from '../../../components/drive/create-menu';
import { installHappyDom } from '../../happy-dom';
import { LAYOUT } from '../../layout-value';
import { menuRows } from '../../menu-rows';
import { click, pressTrigger } from '../../pointer-press';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const realDrive = { ...(await import('@workspace/lib/drive')) };
const realMounts = { ...(await import('../../../components/drive/drive-mount-list')) };
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useBreadcrumb: () => ({ data: [] }),
    useDriveViewPreferences: () => ({ mode: 'list', sortKey: 'name', sortDir: 'asc' }),
}));
mock.module('../../../components/drive/drive-mount-list', () => ({ ...realMounts, useMountLabel: () => 'My Drive' }));
afterAll(() => {
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('../../../components/drive/drive-mount-list', () => realMounts);
});

const { DriveListToolbar } = await import('../../../components/drive/drive-list');
const { LayoutContext } = await import('../../../components/layout/app/layout-context');

const button = (name: string) => document.querySelector<HTMLElement>(`button[aria-label="${name}"]`);

const render = (isMobile: boolean, create: CreateCallbacks) =>
    renderInDocument(
        <LayoutContext.Provider value={{ ...LAYOUT, isMobile }}>
            <DriveListToolbar ownerId="owner-1" mountId="default" showBreadcrumb={false} {...create} />
        </LayoutContext.Provider>,
    );

test('where a view creates one kind, the + is named after it and starts it', async () => {
    const onCreateDoc = mock(() => {});
    await render(true, { onCreateEigenDoc: { doc: onCreateDoc } });
    await click(button('New doc'));
    expect(onCreateDoc).toHaveBeenCalledTimes(1);
});

test('where a view creates more kinds, the + opens a menu of them', async () => {
    await render(true, { onCreateFolder: () => {}, onUploadFile: () => {} });
    await pressTrigger(present(button('New'), 'the +'));
    expect(menuRows()).toEqual(['New folder', 'Upload file']);
});

test.each([
    ['on a computer', false, { onCreateFolder: () => {}, onUploadFile: () => {} }],
    ['on a phone in a view that creates nothing', true, {}],
])('%s the bar has no +', async (_, isMobile, create) => {
    await render(isMobile, create);
    expect(button('New')).toBeNull();
});
