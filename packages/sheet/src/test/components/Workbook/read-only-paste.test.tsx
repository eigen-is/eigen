// A read-only grid pastes nothing: a pasted SVG, image file or Eigen image never reaches the host's hooks, which would
// upload it into the media folder for an image that can't land. A grid that edits hands each to its hook, the Eigen
// images of one paste in one call, so the host inserts them as one step.
import { afterEach, expect, mock, test } from 'bun:test';
import { buildImageClipboardItem, writeEigenClipboard } from '@workspace/lib/clipboard';
import { drivePath } from '@workspace/ui/test/drive-path';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { documentOf } from '../../document';

installHappyDom();

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Workbook } = await import('../../../components/Workbook');

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"></svg>';

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

async function mount(allowEdit: boolean) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const hooks = { onPasteSvgFile: mock(), onPasteImageFile: mock(), onPasteEigenImages: mock() };
    await act(async () => {
        root.render(createElement(Workbook, { stored: documentOf(undefined).stored, allowEdit, hooks }));
    });
    cleanup = async () => {
        await act(async () => root.unmount());
        container.remove();
    };
    const input = container.querySelector<HTMLDivElement>('#sheet-rich-text-editor');
    if (!input) throw new Error('no cell editor');
    input.focus();
    return { input, hooks };
}

async function paste(input: HTMLElement, clipboardData: DataTransfer) {
    await act(async () => {
        input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    });
}

function svgClipboard() {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', SVG);
    return clipboardData;
}

function imageClipboard() {
    const source = drivePath({ id: 'p1', mountId: 'm1', name: 'other.eigensheet', mimeType: 'application/eigensheet' });
    const items = ['cat.png', 'dog.png'].map((mediaName) =>
        buildImageClipboardItem({ mediaName, source, box: { width: 40, height: 30 } }),
    );
    const clipboardData = new DataTransfer();
    writeEigenClipboard(new ClipboardEvent('copy', { clipboardData }), { version: 1, items });
    return clipboardData;
}

test('a read-only grid hands a pasted SVG or Eigen image to no hook', async () => {
    const { input, hooks } = await mount(false);
    await paste(input, svgClipboard());
    await paste(input, imageClipboard());
    expect(hooks.onPasteSvgFile).not.toHaveBeenCalled();
    expect(hooks.onPasteImageFile).not.toHaveBeenCalled();
    expect(hooks.onPasteEigenImages).not.toHaveBeenCalled();
});

test('a grid that edits hands a pasted SVG and the Eigen images, in one call, to their hooks', async () => {
    const { input, hooks } = await mount(true);
    await paste(input, svgClipboard());
    await paste(input, imageClipboard());
    expect(hooks.onPasteSvgFile).toHaveBeenCalledTimes(1);
    expect(hooks.onPasteEigenImages).toHaveBeenCalledTimes(1);
    expect(hooks.onPasteEigenImages.mock.calls[0]?.[0].map((item: { mediaName: string }) => item.mediaName)).toEqual([
        'cat.png',
        'dog.png',
    ]);
});
