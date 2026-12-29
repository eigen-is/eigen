// The right end of a document's bar reads the same in every app: the bell stands just left of Share, or of the eye for
// someone who may only read.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { installHappyDom } from '../../../happy-dom';
import { renderInDocument } from '../../../render-in-document';

installHappyDom();

const watch = { direct: false, label: 'Watch', isPending: false, toggle: () => {} };
const realDrive = { ...(await import('@workspace/lib/drive')) };
mock.module('@workspace/lib/drive', () => ({ ...realDrive, useWatchToggle: () => watch }));
afterAll(() => {
    mock.module('@workspace/lib/drive', () => realDrive);
});

const { createElement } = await import('react');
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
