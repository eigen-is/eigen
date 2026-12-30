// A progress bar tells a screen reader how full it is, as a number and as a percentage.
import { expect, test } from 'bun:test';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { createElement } = await import('react');
const { Progress } = await import('../../components/progress');

test.each([
    [0, '0', '0%'],
    [40, '40', '40%'],
    [100, '100', '100%'],
])('a bar at %d says so', async (value, now, text) => {
    const { container, unmount } = await renderInDocument(createElement(Progress, { 'aria-label': 'Storage', value }));
    const bar = container.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute('aria-valuenow')).toBe(now);
    expect(bar?.getAttribute('aria-valuetext')).toBe(text);
    await unmount();
});
