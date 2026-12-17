// The line Mail shows while the away reply is on says until when, or from when for one that starts later, and Turn off
// turns it off at once, with no question, since the message stays.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { formatDayMonth } from '@workspace/lib/date';
import type { AwayReply, UserSettingsView } from '@workspace/lib/types/settings';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const update = mock((_settings: UserSettingsView) => {});
// A copy, because mock.module rewrites a loaded module's exports in place, and afterAll puts the original back.
const realSpace = { ...(await import('@workspace/lib/space')) };
mock.module('@workspace/lib/space', () => ({
    ...realSpace,
    useUpdateSpaceSettings: () => ({ mutate: update }),
}));
afterAll(() => {
    mock.module('@workspace/lib/space', () => realSpace);
});

const { act, createElement } = await import('react');
const { AwayReplyNotice } = await import('../../../components/mail/away-reply-notice');

let unmount = async () => {};
afterEach(() => unmount());

const DAY = 24 * 60 * 60 * 1000;
const day = (time: number) => formatDayMonth(new Date(time), { weekday: 'short' });

async function line(reply: AwayReply): Promise<string | null> {
    ({ unmount } = await renderInDocument(createElement(AwayReplyNotice, { reply })));
    const text = document.body.textContent;
    await unmount();
    return text;
}

test('says until when the reply runs, or from when', async () => {
    const now = Date.now();
    expect(await line({ on: true, end: now + 3 * DAY })).toBe(
        `Your away reply is on until ${day(now + 2 * DAY)}. Turn off`,
    );
    expect(await line({ on: true })).toBe('Your away reply is on. Turn off');
    expect(await line({ on: true, start: now + DAY })).toBe(`Your away reply starts on ${day(now + DAY)}. Turn off`);
});

test('Turn off turns the reply off at once', async () => {
    ({ unmount } = await renderInDocument(createElement(AwayReplyNotice, { reply: { on: true } })));
    await act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Turn off')?.click());
    expect(update.mock.calls).toEqual([[{ email: { awayReply: { on: false } } }]]);
});
