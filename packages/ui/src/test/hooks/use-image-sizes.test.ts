import { expect, test } from 'bun:test';
import { loadPictures } from '../crop-gestures';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { useImageSizes } = await import('../../hooks/use-image-sizes');

const arrivals = new Map<string, () => void>();
loadPictures(async (url) => {
    await new Promise<void>((resolve) => arrivals.set(url, resolve));
    return url === 'broken' ? null : { width: Number(url), height: 10 };
});

test('pictures that load one by one cost one render, a broken one as null', async () => {
    const urls = ['300', '200', '100', 'broken'];
    const rendered: ReturnType<typeof useImageSizes>[] = [];
    function Harness() {
        rendered.push(useImageSizes(urls));
        return null;
    }
    await renderInDocument(createElement(Harness));
    for (const url of urls) await act(async () => arrivals.get(url)?.());
    expect(rendered.map((sizes) => [...sizes])).toEqual([
        [],
        [
            ['300', { width: 300, height: 10 }],
            ['200', { width: 200, height: 10 }],
            ['100', { width: 100, height: 10 }],
            ['broken', null],
        ],
    ]);
});
