// Paging to the next file in quick look starts that file at its top, whichever kind of preview scrolls.
import { expect, mock, test } from 'bun:test';
import { subjectFromPath } from '@workspace/lib/file-subject';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const session = { user: { id: 'owner-1' } };
const realAuth = await import('@workspace/lib/auth');
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => false }));

// Both files are already loaded, as when you page back to one: no loader comes between them.
const textPreview = { data: { mode: 'markdown', body: '<p>Meeting notes</p>' }, isLoading: false };
const cardPreview = { data: { cards: [], dropped: 0, total: 0 }, status: 'success' };
const realDrive = await import('@workspace/lib/drive');
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useTextPreview: () => textPreview,
    useVCardPreview: () => cardPreview,
}));

const { act, createElement, useEffect } = await import('react');
const { PreviewProvider, usePreview } = await import('../../../components/preview-provider/preview-provider');

test.each([
    ['notes.md', 'text/markdown'],
    ['contacts.vcf', 'text/vcard'],
])('the file after a scrolled %s opens at its top', async (name, mimeType) => {
    const first = subjectFromPath(drivePath({ id: 'path-1', name, mimeType }));
    const second = subjectFromPath(drivePath({ id: 'path-2', name: `next ${name}`, mimeType }));
    function Opener() {
        const { openPreview } = usePreview();
        useEffect(() => openPreview(first, [first, second]), [openPreview]);
        return null;
    }
    await renderInDocument(createElement(PreviewProvider, null, createElement(Opener)));
    const lightbox = document.querySelector('[data-slot="preview-lightbox"]');
    const pane = () => {
        const element = lightbox?.querySelector('.overflow-auto');
        if (!element) throw new Error('the preview drew no scroll pane');
        return element;
    };
    pane().scrollTop = 400;
    expect(pane().scrollTop).toBe(400);

    await act(async () => {
        lightbox?.querySelector<HTMLElement>('button[title="Next (→)"]')?.click();
    });
    expect(lightbox?.querySelector('h2')?.textContent).toBe(`next ${name}`);
    expect(pane().scrollTop).toBe(0);
});
