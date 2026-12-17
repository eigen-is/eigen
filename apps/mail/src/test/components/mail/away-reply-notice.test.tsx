// The line Mail shows while the away reply is on says until when, or from when for one that starts later, and links to
// where Space changes it.
import { afterEach, expect, test } from 'bun:test';
import { getSpaceAppUrl } from '@workspace/lib/api';
import { formatDayMonth } from '@workspace/lib/date';
import type { AwayReply } from '@workspace/lib/types/settings';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { createElement } = await import('react');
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
        `Your away reply is on until ${day(now + 2 * DAY)}. Change`,
    );
    expect(await line({ on: true })).toBe('Your away reply is on. Change');
    expect(await line({ on: true, start: now + DAY })).toBe(`Your away reply starts on ${day(now + DAY)}. Change`);
});

test('Change opens the away reply in Space', async () => {
    ({ unmount } = await renderInDocument(createElement(AwayReplyNotice, { reply: { on: true } })));
    expect(document.querySelector('a')?.getAttribute('href')).toBe(getSpaceAppUrl('email#away-reply'));
});
