// An invitation's card offers View in Calendar, except for one the spam filter held in Spam, whose event is not on the
// calendar yet: its card says that Not spam adds it. One that isn't for the reader files nowhere and offers neither.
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
    forRecipient: true,
    uid: 'meeting-1',
    summary: 'Planning',
    startTime: new Date('2026-01-05T14:00:00Z'),
    endTime: new Date('2026-01-05T15:00:00Z'),
    allDay: false,
    timezone: 'UTC',
    location: null,
    organizer: { email: 'ann@example.com' },
};

async function card(held: boolean, changed: Partial<CalendarInvite> = {}) {
    const rendered = await renderInDocument(
        createElement(CalendarInviteWidget, { invite: { ...invite, ...changed }, held }),
    );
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

test('an invitation kept off the calendar for its sender says why and offers no meeting to open, held or not', async () => {
    for (const held of [false, true]) {
        const container = await card(held, { senderUnverified: true });
        expect(container.querySelector('a')).toBeNull();
        expect(container.textContent).toContain(
            'Not automatically added to your calendar, because the sender could not be verified.',
        );
        expect(container.textContent).not.toContain('Not spam');
        await unmount();
    }
});

test('an invitation that is not for the reader offers neither, held or not', async () => {
    for (const held of [false, true]) {
        const container = await card(held, { forRecipient: false });
        expect(container.querySelector('a')).toBeNull();
        expect(container.textContent).not.toContain('Not spam');
        expect(container.textContent).toContain('Planning');
        await unmount();
    }
});

test('a meeting address in the location is a link', async () => {
    const container = await card(true, { location: 'Room 4, https://meet.example.com/a' });
    const link = container.querySelector('a');
    expect(link?.getAttribute('href')).toBe('https://meet.example.com/a');
    expect(link?.parentElement?.textContent).toBe('Room 4, https://meet.example.com/a');
});

test.each([
    [{ email: 'zoe@xn--mnchen-3ya.de' }, 'Organizer: zoe@münchen.de'],
    [{ email: 'zoe@xn--mnchen-3ya.de', name: 'Zoe' }, 'Organizer: Zoe <zoe@münchen.de>'],
])('an organizer the file spells in xn-- reads with the letters of the domain', async (organizer, line) => {
    const container = await card(false, { organizer });
    expect(container.textContent).toContain(line);
});
