// The read-only body of an event, drawn from data alone. What is pinned here is the all-day reading —
// the calendar domain stores midnight UTC with an EXCLUSIVE end, so a one-day event spans two stored
// dates and must still show one day — plus the two things a file's event carries that a stored one does
// not always: a cancellation, and guests the payload did not list. It reads as every opened item does, without the
// block: its title and time, its meta line, then its sections.
import { expect, mock, test } from 'bun:test';
import type { EventDetailCardProps } from '../../../components/calendar/event-detail-card';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const session = { user: { id: 'owner-1' } };
const realAuth = await import('@workspace/lib/auth');
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => false }));

const { createElement } = await import('react');
const { EventDetailCard } = await import('../../../components/calendar/event-detail-card');

async function render(props: EventDetailCardProps): Promise<string> {
    const { container, unmount } = await renderInDocument(createElement(EventDetailCard, props));
    const text = container.textContent ?? '';
    await unmount();
    return text;
}

test('a one-day all-day event reads as one day, whatever zone the viewer is in', async () => {
    const text = await render({
        title: 'Autumn market',
        start: new Date('2026-09-20'),
        end: new Date('2026-09-21'),
        allDay: true,
    });

    expect(text).toContain('Autumn market');
    expect(text).toContain('Sunday, 20 Sep 2026');
    expect(text).not.toContain('21 Sep');
});

test('a multi-day all-day event names its last day, not the exclusive bound', async () => {
    const text = await render({
        title: 'Festival',
        start: new Date('2026-09-20'),
        end: new Date('2026-09-23'),
        allDay: true,
    });

    expect(text).toContain('Sunday, 20 Sep 2026');
    expect(text).toContain('Tuesday, 22 Sep 2026');
});

test('a canceled event says so', async () => {
    const text = await render({
        title: 'Autumn market',
        start: new Date('2026-09-20T09:00:00Z'),
        end: new Date('2026-09-20T10:00:00Z'),
        allDay: false,
        status: 'cancelled',
    });
    expect(text).toContain('Canceled');
});

test("an event is its title, time, zone and repeat with no block, its meta, then its sections and the surface's own", async () => {
    const { container, unmount } = await renderInDocument(
        createElement(
            EventDetailCard,
            {
                title: 'Autumn market',
                start: new Date('2026-09-20T09:00:00Z'),
                end: new Date('2026-09-20T10:00:00Z'),
                allDay: false,
                timezone: 'Europe/Amsterdam',
                rrule: 'FREQ=WEEKLY;BYDAY=SU',
                location: 'Grote Markt',
                description: 'Bring a bag.',
                attendees: [{ email: 'ada@example.com', name: 'Ada', status: 'accepted', role: 'required' }],
                meta: 'Work',
            },
            createElement('section', null, 'RSVP'),
        ),
    );
    const [title, when, meta, ...sections] = [...(container.firstElementChild?.children ?? [])];
    expect(container.querySelector('.eigen-block')).toBeNull();
    expect(title?.tagName).toBe('H2');
    expect(title?.textContent).toBe('Autumn market');
    expect(when?.textContent).toContain('Amsterdam time zone');
    expect(when?.textContent).toContain('Every week on Sunday');
    expect(meta?.textContent).toBe('Work');
    expect(sections.map((section) => section.querySelector('h3')?.textContent ?? section.textContent)).toEqual([
        'Location',
        'Guests',
        'Description',
        'RSVP',
    ]);
    await unmount();
});

test('an event without a title reads (No title)', async () => {
    const text = await render({
        title: '',
        start: new Date('2026-09-20T09:00:00Z'),
        end: new Date('2026-09-20T10:00:00Z'),
        allDay: false,
    });
    expect(text).toContain('(No title)');
});

// A payload lists only the first ICS_PREVIEW_MAX_ATTENDEES guests, so the card says how many it is not showing.
test('the guests an event holds beyond the ones listed are counted', async () => {
    const text = await render({
        title: 'Autumn market',
        start: new Date('2026-09-20T09:00:00Z'),
        end: new Date('2026-09-20T10:00:00Z'),
        allDay: false,
        attendees: [{ email: 'ada@example.com', name: 'Ada', status: 'accepted', role: 'required' }],
        remainingAttendees: 150,
    });

    // With no breakdown to show, the header counts every guest the event has, not the ones the payload carried.
    expect(text).toContain('151 guests');
    expect(text).toContain('and 150 more guests');
});

test('a truncated guest list says nothing about how the event replied', async () => {
    const text = await render({
        title: 'Autumn market',
        start: new Date('2026-09-20T09:00:00Z'),
        end: new Date('2026-09-20T10:00:00Z'),
        allDay: false,
        attendees: [
            { email: 'ada@example.com', name: 'Ada', status: 'accepted', role: 'required' },
            { email: 'bob@example.com', name: 'Bob', status: 'declined', role: 'required' },
        ],
        remainingAttendees: 149,
    });

    expect(text).toContain('151 guests');
    expect(text).toContain('and 149 more guests');
    expect(text).not.toContain('accepted');
    expect(text).not.toContain('declined');
});

test('a guest list the payload carried whole keeps its breakdown', async () => {
    const text = await render({
        title: 'Autumn market',
        start: new Date('2026-09-20T09:00:00Z'),
        end: new Date('2026-09-20T10:00:00Z'),
        allDay: false,
        attendees: [
            { email: 'ada@example.com', name: 'Ada', status: 'accepted', role: 'required' },
            { email: 'bob@example.com', name: 'Bob', status: 'declined', role: 'required' },
        ],
    });

    expect(text).toContain('1 accepted, 1 declined');
    expect(text).not.toContain('2 guests');
});

test('what the event does not carry draws nothing', async () => {
    const text = await render({
        title: 'Autumn market',
        start: new Date('2026-09-20T09:00:00Z'),
        end: new Date('2026-09-20T10:00:00Z'),
        allDay: false,
        timezone: 'Europe/Amsterdam',
        rrule: 'FREQ=WEEKLY;BYDAY=SU',
        location: 'Grote Markt',
        description: 'Bring a bag.',
    });

    expect(text).toContain('Amsterdam time zone');
    expect(text).toContain('Every week on Sunday');
    expect(text).toContain('Grote Markt');
    expect(text).toContain('Bring a bag.');
    expect(text).not.toContain('guest');
});

test('web addresses in the location and description are links on one line, with the whole address in the DOM', async () => {
    const meeting = `https://meet.example.com/${'room'.repeat(40)}`;
    const description = `Agenda: https://example.com/agenda.\n<${meeting}>\r\njavascript:alert(1) data:text/html,x www.example.com`;
    const { container, unmount } = await renderInDocument(
        createElement(EventDetailCard, {
            title: 'Standup',
            start: new Date('2026-09-20T09:00:00Z'),
            end: new Date('2026-09-20T10:00:00Z'),
            allDay: false,
            location: `Room 4, ${meeting}`,
            description,
        }),
    );
    const links = [...container.querySelectorAll('a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual([meeting, 'https://example.com/agenda', meeting]);
    for (const link of links) {
        expect(link.getAttribute('href')).toBe(link.textContent);
        expect(link.title).toBe(link.textContent ?? '');
        expect(link.classList.contains('truncate')).toBe(true);
        expect(link.target).toBe('_blank');
        expect(link.rel).toBe('noopener noreferrer');
    }
    expect(container.querySelector('.whitespace-pre-wrap')?.textContent).toBe(description);
    await unmount();
});
