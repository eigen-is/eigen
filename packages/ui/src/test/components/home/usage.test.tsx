// Home data (mail, contacts and calendar) and Drive each have a limit of their own, so a bar tells how full one of them
// is, never their sum. The sidebar's storage button is read as one text, its bar's percentage included, so a size that
// isn't known must not read as 0%.
import { afterAll, describe, expect, mock, test } from 'bun:test';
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

const { StorageUsage, StorageUsageBars } = await import('../../../components/home');

const MB = 1024 * 1024;
const sizeOf = (homeDataMB: number, driveMB: number): HomeSizeResponse => ({
    homeData: { used: homeDataMB * MB, max: 100 * MB },
    drive: { default: { used: driveMB * MB, max: 500 * MB } },
    total: { used: (homeDataMB + driveMB) * MB },
});
const FULL_DRIVE = sizeOf(5, 500);
const FULL_HOME_DATA = sizeOf(94, 10);

const barsOf = (container: HTMLElement) =>
    [...container.querySelectorAll('[role="progressbar"]')].map((bar) => ({
        name: bar.getAttribute('aria-label'),
        percentage: bar.getAttribute('aria-valuetext'),
        red: bar.querySelector('.bg-destructive') !== null,
    }));

// Chrome reads a bar inside a button as its percentage alone, so the word has to be the button's own text.
test('the narrow sidebar, which shows only the bar, still says Storage', async () => {
    size = undefined;
    const { container } = await renderInDocument(<StorageUsage budget="drive" condensed />);
    expect(container.querySelector('button')?.textContent).toBe('Storage');
});

test("storage that didn't load has no percentage", async () => {
    size = undefined;
    const { container } = await renderInDocument(<StorageUsage budget="drive" />);
    expect(barsOf(container)).toEqual([{ name: 'Storage', percentage: null, red: false }]);
});

describe.each([
    ['a full Drive', FULL_DRIVE, 'drive', '100%', '500.00 MB / 500.00 MB', true],
    ['a full Drive', FULL_DRIVE, 'homeData', '5%', '5.00 MB / 100.00 MB', false],
    ['a full mailbox', FULL_HOME_DATA, 'homeData', '94%', '94.00 MB / 100.00 MB', true],
    ['a full mailbox', FULL_HOME_DATA, 'drive', '2%', '10.00 MB / 500.00 MB', false],
] as const)('%s', (_what, stored, budget, percentage, numbers, nearlyFull) => {
    test(`the ${budget} bar reads ${percentage}`, async () => {
        size = stored;
        const { container } = await renderInDocument(<StorageUsage budget={budget} />);
        expect(barsOf(container)).toEqual([{ name: 'Storage', percentage, red: nearlyFull }]);
        expect(container.querySelector('button')?.textContent).toStartWith(`Storage${numbers}`);
    });

    test(`the ${budget} warning ${nearlyFull ? 'shows' : 'stays away'}`, async () => {
        size = stored;
        const { container } = await renderInDocument(<StorageUsage budget={budget} onlyWhenNearlyFull />);
        expect(barsOf(container)).toHaveLength(nearlyFull ? 1 : 0);
    });
});

test.each(['homeData', 'drive'] as const)('the details of the %s bar list both limits', async (budget) => {
    size = sizeOf(20, 30);
    const { container } = await renderInDocument(<StorageUsage budget={budget} />);
    expect(container.querySelector('button')?.textContent).toEndWith(
        'Mail20.00 MB / 100.00 MBDrive30.00 MB / 500.00 MB',
    );
});

test('Admin shows a bar per limit, each with its own numbers and color, and no total', async () => {
    const { container } = await renderInDocument(<StorageUsageBars data={FULL_DRIVE} />);
    expect(barsOf(container)).toEqual([
        { name: 'Mail', percentage: '5%', red: false },
        { name: 'Drive', percentage: '100%', red: true },
    ]);
    expect(container.textContent).toBe('Mail5.00 MB / 100.00 MBDrive500.00 MB / 500.00 MB');
});
