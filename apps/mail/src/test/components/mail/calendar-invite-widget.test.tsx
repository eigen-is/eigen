// An invitation's card offers View in Calendar, except for one the spam filter held in Spam, whose event is not on the
// calendar yet: its card says that Not spam adds it.
import { afterEach, expect, test } from 'bun:test';
import type { CalendarInvite } from '@workspace/lib/types/mail';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { createElement } = await import('react');
const { CalendarInviteWidget } = await import('../../../components/mail/calendar-invite-widget');

let unmount = async () => {};
afterEach(() => unmount());

const invite: CalendarInvite = {
    method: 'REQUEST',
    uid: 'meeting-1',
    summary: 'Planning',
    startTime: new Date('2026-01-05T14:00:00Z'),
    endTime: new Date('2026-01-05T15:00:00Z'),
    allDay: false,
    timezone: 'UTC',
    location: null,
    organizer: { email: 'ann@example.com' },
};

async function card(held: boolean) {
    const rendered = await renderInDocument(createElement(CalendarInviteWidget, { invite, held }));
    unmount = rendered.unmount;
    return rendered.container;
}

test('an invitation that was not held offers View in Calendar', async () => {
    const container = await card(false);
    expect(container.querySelector('a')?.textContent).toBe('View in Calendar');
    expect(container.textContent).not.toContain('Not spam');
});

test('a held invitation says Not spam adds it, and offers no meeting to open', async () => {
    const container = await card(true);
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toContain('In Spam. Not spam adds it to your calendar.');
});
