// The Away reply section says how the reply stands, off, on with or without a last day, starting later or ended, and
// its Edit opens the dialog on the stored reply.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { formatDayMonth } from '@workspace/lib/date';
import type { AwayReply } from '@workspace/lib/types/settings';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

let reply: AwayReply | undefined;
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realSpace = { ...(await import('@workspace/lib/space')) };
mock.module('@workspace/lib/space', () => ({
    ...realSpace,
    useSpaceSettings: () => ({ data: { email: { awayReply: reply } }, isError: false }),
    useUpdateSpaceSettings: () => ({ mutateAsync: async () => ({}) }),
}));
afterAll(() => {
    mock.module('@workspace/lib/space', () => realSpace);
});

const { act, createElement } = await import('react');
const { AwayReplySection } = await import('../../../components/space/away-reply-section');

let unmount = async () => {};
afterEach(() => unmount());

const DAY = 24 * 60 * 60 * 1000;
const day = (time: number) => formatDayMonth(new Date(time), { weekday: 'short' });

async function status(stored: AwayReply | undefined): Promise<string | null | undefined> {
    reply = stored;
    ({ unmount } = await renderInDocument(createElement(AwayReplySection)));
    const text = document.querySelector('section p')?.textContent;
    await unmount();
    return text;
}

test('says how the reply stands', async () => {
    const now = Date.now();
    const off = "Off. Turn it on to tell people who write to you that you're away.";
    expect(await status(undefined)).toBe(off);
    expect(await status({ on: false, end: now + DAY })).toBe(off);
    expect(await status({ on: true })).toBe('Your away reply is on.');
    expect(await status({ on: true, end: now + 3 * DAY })).toBe(`Your away reply is on until ${day(now + 2 * DAY)}.`);
    expect(await status({ on: true, start: now + DAY })).toBe(`Your away reply starts on ${day(now + DAY)}.`);
    expect(await status({ on: true, end: now - DAY })).toBe(`Your away reply ended on ${day(now - 2 * DAY)}.`);
});

test('Edit opens the dialog on the stored reply', async () => {
    reply = { on: true, html: '<p>Back soon.</p>' };
    ({ unmount } = await renderInDocument(createElement(AwayReplySection)));
    await act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Edit')?.click());
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe('Away reply');
    expect(document.querySelector('[role="dialog"] .ProseMirror')?.textContent).toBe('Back soon.');
});
