// The provider behind useUpload: a chip failed with a reason shows that reason, and a chip's cancel runs the
// caller's cancel and takes the chip away.
import { expect, test } from 'bun:test';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { UploadProvider, useUpload } = await import('../../../components/upload-provider/upload-provider');

type Uploads = ReturnType<typeof useUpload>;

async function renderProvider() {
    let uploads: Uploads | undefined;
    function Probe() {
        uploads = useUpload();
        return null;
    }
    const { container } = await renderInDocument(createElement(UploadProvider, null, createElement(Probe)));
    if (!uploads) throw new Error('the provider did not render');
    const lines = () => [...container.querySelectorAll('p')].map((line) => line.textContent);
    return { uploads, container, lines };
}

test('a chip failed with a reason shows that reason', async () => {
    const { uploads, lines } = await renderProvider();
    await act(async () => uploads.createUpload('cat.png').error('Not added to the sheet'));
    expect(lines()).toEqual(['cat.png', 'Not added to the sheet']);
});

test("a chip's cancel runs the caller's cancel and removes the chip", async () => {
    const { uploads, container, lines } = await renderProvider();
    let cancelled = 0;
    await act(async () => {
        uploads.createUpload('cat.png', () => cancelled++);
    });
    expect(lines()).toEqual(['Uploading cat.png']);
    const cancel = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Cancel');
    await act(async () => cancel?.click());
    expect(cancelled).toBe(1);
    expect(lines()).toEqual([]);
});
