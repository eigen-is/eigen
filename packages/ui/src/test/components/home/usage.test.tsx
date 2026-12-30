// The sidebar's storage button is read as one text, its bar's percentage included, so a size that isn't known must
// not read as 0%.
import { afterAll, expect, mock, test } from 'bun:test';
import type { HomeSizeResponse } from '@workspace/lib/types/settings';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

let size: HomeSizeResponse | undefined;
const realHome = { ...(await import('@workspace/lib/home')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/home', () => ({ ...realHome, useHomeSize: () => ({ data: size, isLoading: false }) }));
mock.module('@workspace/lib/public', () => ({ ...realPublic, useHomeDataLabel: () => 'Mail' }));
afterAll(() => {
    mock.module('@workspace/lib/home', () => realHome);
    mock.module('@workspace/lib/public', () => realPublic);
});

const { StorageUsage } = await import('../../../components/home');

async function percentage() {
    const { container } = await renderInDocument(<StorageUsage />);
    return container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuetext');
}

// Chrome reads a bar inside a button as its percentage alone, so the word has to be the button's own text.
test('the narrow sidebar, which shows only the bar, still says Storage', async () => {
    size = undefined;
    const { container } = await renderInDocument(<StorageUsage condensed />);
    expect(container.querySelector('button')?.textContent).toBe('Storage');
});

test('the storage bar says how much of the quota is used', async () => {
    size = { total: { used: 3, max: 10 }, homeData: { used: 1, max: 5 }, drive: { default: { used: 2, max: 5 } } };
    expect(await percentage()).toBe('30%');
});

test("storage that didn't load has no percentage", async () => {
    size = undefined;
    expect(await percentage()).toBeNull();
});
