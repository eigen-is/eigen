// Home data (mail, contacts and calendar) and Drive each have a limit of their own, so a bar tells how full one of them
// is, never their sum. A screen reader hears the bar's name and its numbers and, before a click, nothing of the closed
// details. A size that isn't known must not read as 0%.
import { afterAll, describe, expect, mock, test } from 'bun:test';
import { present } from '@workspace/lib/test/present';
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

const { act } = await import('react');
const { StorageUsage, StorageUsageBars } = await import('../../../components/home');

const MB = 1024 * 1024;
const sizeOf = (homeDataMB: number, driveMB: number): HomeSizeResponse => ({
    homeData: { used: homeDataMB * MB, max: 100 * MB },
    drive: { default: { used: driveMB * MB, max: 500 * MB } },
    total: { used: (homeDataMB + driveMB) * MB },
});
const FULL_DRIVE = sizeOf(5, 500);
const NEARLY_FULL_HOME_DATA = sizeOf(86, 10);

const barsOf = (container: HTMLElement) =>
    [...container.querySelectorAll('[role="progressbar"]')].map((bar) => ({
        name: bar.getAttribute('aria-label'),
        valueText: bar.getAttribute('aria-valuetext'),
        color: bar.querySelector('.bg-destructive') ? 'red' : bar.querySelector('.bg-warning') ? 'amber' : null,
    }));

// The bar's value text is null for a size nobody knows.
test.each([
    ['its numbers', sizeOf(5, 95), '95.00 MB / 500.00 MB'],
    ['no numbers when the size is unknown', undefined, null],
])('the narrow sidebar shows only the bar, with %s and nothing to click', async (_what, stored, valueText) => {
    size = stored;
    const { container } = await renderInDocument(<StorageUsage budget="drive" condensed />);
    expect(container.querySelectorAll('button')).toHaveLength(0);
    expect(barsOf(container)).toEqual([{ name: 'Storage', valueText, color: null }]);
    expect(container.textContent).toBe('');
});

test("storage that didn't load has no percentage", async () => {
    size = undefined;
    const { container } = await renderInDocument(<StorageUsage budget="drive" />);
    expect(barsOf(container)).toEqual([{ name: 'Storage', valueText: null, color: null }]);
});

describe.each([
    ['a full Drive', FULL_DRIVE, 'drive', '100%', '500.00 MB / 500.00 MB', 'red'],
    ['a full Drive', FULL_DRIVE, 'homeData', '5%', '5.00 MB / 100.00 MB', null],
    ['a nearly full mailbox', NEARLY_FULL_HOME_DATA, 'homeData', '86%', '86.00 MB / 100.00 MB', 'red'],
    ['a nearly full mailbox', NEARLY_FULL_HOME_DATA, 'drive', '2%', '10.00 MB / 500.00 MB', null],
    ['a Drive over a lowered limit', sizeOf(5, 600), 'drive', '100%', '600.00 MB / 500.00 MB', 'red'],
    ['a mailbox at 70%', sizeOf(70, 10), 'homeData', '70%', '70.00 MB / 100.00 MB', 'amber'],
] as const)('%s', (_what, stored, budget, percentage, numbers, color) => {
    test(`the ${budget} bar reads ${percentage}`, async () => {
        size = stored;
        const { container } = await renderInDocument(<StorageUsage budget={budget} />);
        expect(barsOf(container)).toEqual([{ name: 'Storage', valueText: percentage, color }]);
        expect(container.querySelector('button')?.textContent).toBe(`Storage${numbers}`);
    });

    test(`the ${budget} warning ${color === 'red' ? 'shows' : 'stays away'}`, async () => {
        size = stored;
        const { container } = await renderInDocument(<StorageUsage budget={budget} onlyWhenNearlyFull />);
        expect(barsOf(container)).toHaveLength(color === 'red' ? 1 : 0);
    });
});

test.each([
    ['homeData', '20.00 MB / 100.00 MB'],
    ['drive', '30.00 MB / 500.00 MB'],
] as const)('a click on the %s bar lists both limits below it', async (budget, numbers) => {
    size = sizeOf(20, 30);
    const { container } = await renderInDocument(<StorageUsage budget={budget} />);
    const trigger = present(container.querySelector('button'), 'the storage button');
    expect(container.textContent).toBe(`Storage${numbers}`);

    await act(async () => trigger.click());
    expect(container.textContent).toBe(`Storage${numbers}Mail20.00 MB / 100.00 MBDrive30.00 MB / 500.00 MB`);
    expect(trigger.textContent).toBe(`Storage${numbers}`);

    await act(async () => trigger.click());
    expect(container.textContent).toBe(`Storage${numbers}`);
});

test('Admin shows a bar per limit, each with its own numbers and color, and no total', async () => {
    const { container } = await renderInDocument(<StorageUsageBars data={FULL_DRIVE} />);
    expect(barsOf(container)).toEqual([
        { name: 'Mail', valueText: '5%', color: null },
        { name: 'Drive', valueText: '100%', color: 'red' },
    ]);
    expect(container.textContent).toBe('Mail5.00 MB / 100.00 MBDrive500.00 MB / 500.00 MB');
});
