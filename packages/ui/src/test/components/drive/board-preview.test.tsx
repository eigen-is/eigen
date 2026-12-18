// Quick look and Drive's details draw a board's preview inside the class its styles hang on, since the server sends
// plain class names only.
import { expect, mock, test } from 'bun:test';
import { subjectFromPath } from '@workspace/lib/file-subject';
import { DRIVE_MIME_STICKIES, DRIVE_TYPE_STICKIES } from '@workspace/lib/types/drive';
import type { TextPreviewResult } from '@workspace/lib/types/preview';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const session = { user: { id: 'owner-1' } };
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => false }));

const textPreview: TextPreviewResult = { mode: 'eigenstickies', body: '<div class="board">To Do</div>' };
const realDrive = { ...(await import('@workspace/lib/drive')) };
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useTextPreview: () => ({ data: textPreview, isLoading: false }),
}));

const { createElement } = await import('react');
const { PreviewContext } = await import('../../../components/preview-provider/preview-context');
const { FilePreview } = await import('../../../components/drive/file-preview');
const { DrivePreview } = await import('../../../components/drive/drive-preview');

const path = drivePath({ name: 'Plan.eigenstickies', type: DRIVE_TYPE_STICKIES, mimeType: DRIVE_MIME_STICKIES });
const preview = { openPreview: () => {}, updatePreview: () => {}, closePreview: () => {}, isPreviewOpen: true };

const boardTexts = () => [...document.querySelectorAll('.eigenstickies-preview > .board')].map((el) => el.textContent);

test('quick look draws a board', async () => {
    const subject = subjectFromPath(path);
    const { unmount } = await renderInDocument(
        createElement(
            PreviewContext.Provider,
            { value: preview },
            createElement(FilePreview, {
                subject,
                siblings: [subject],
                onClose: () => {},
                onPrev: () => {},
                onNext: () => {},
            }),
        ),
    );
    expect(boardTexts()).toEqual(['To Do']);
    await unmount();
});

test("Drive's details draw a board at the width its columns are composed at", async () => {
    const { container, unmount } = await renderInDocument(createElement(DrivePreview, { path }));
    expect(boardTexts()).toEqual(['To Do']);
    expect(container.querySelector<HTMLElement>('.eigenstickies-preview')?.style.width).toBe('960px');
    await unmount();
});
