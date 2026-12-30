// The guest list's header: the organizer counts in the breakdown like any guest, so the parts add up to the whole, and
// the header shows only the breakdown, as its host names the list. The organizer's reply is their own attendee row's,
// by stamp, or accepted when the file lists them only as organizer. A stamped guest is the person the stamp names, a
// former member as deleted, and a bare line is named as any address is: by the viewer's card, else its own name. Guests
// the server left out are counted under the listed ones, and a copy of the addresses says how many of all it holds.
import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { Attendee, Organizer } from '@workspace/lib/types/calendar';
import type { Person } from '@workspace/lib/types/public';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const session = { user: { id: 'owner-1' }, isLoading: false };
const realAuth = await import('@workspace/lib/auth');
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => false }));

const OLGA = testRef('olga'.padEnd(32, '0'));
const OLD_ANNA = testRef('oldanna'.padEnd(32, '0'));
const SUPPORT = testRef(`team_${'support'.padEnd(32, '0')}`);
const LOOKUP: Record<string, Person> = {
    [OLGA]: { kind: 'member', name: 'Olga Smit', email: 'olga@example.com', avatar: `p/avatar/${OLGA}` },
    [OLD_ANNA]: { kind: 'former', name: 'Anna Jansen' },
    [SUPPORT]: { kind: 'team', name: 'Support', avatar: `p/avatar/${SUPPORT}` },
    'ada@else.test': { kind: 'email', email: 'ada@else.test', memberDomain: false },
    'bo@else.test': { kind: 'email', email: 'bo@else.test', memberDomain: false },
};
const CARDS = [{ id: 'c1', etag: 'e1', firstName: 'Ada', lastName: 'Byron', email: ['ada@else.test'], phone: [] }];
const asked: string[] = [];
// The lookup answers once this settles, so a test can hold it back.
let lookupAnswers = Promise.resolve();
beforeEach(() => {
    asked.length = 0;
    lookupAnswers = Promise.resolve();
    spyOn(globalThis, 'fetch').mockImplementation(
        Object.assign(
            async (input: URL | RequestInfo, init?: RequestInit) => {
                const { ids }: { ids: string[] } = JSON.parse(String(init?.body ?? '{"ids":[]}'));
                asked.push(...ids);
                await lookupAnswers;
                if (String(input).endsWith('/users/lookup'))
                    return Response.json(Object.fromEntries(ids.map((id) => [id, LOOKUP[id]])));
                return Response.json(String(input).endsWith('/contacts') ? CARDS : {});
            },
            { preconnect: fetch.preconnect },
        ),
    );
});
afterEach(() => mock.restore());

const { act, createElement } = await import('react');
const { toast } = await import('sonner');
const { AttendeeList } = await import('../../../components/calendar/attendee-list');

const organizer = { email: 'olga@example.com', name: 'Olga' };

function guest(email: string, status: Attendee['status']): Attendee {
    return { email, status, role: 'required' };
}

async function copyEmails(
    attendees: Attendee[],
    beforeClick: () => Promise<void>,
    organizer?: Organizer,
    remaining?: number,
): Promise<string[]> {
    const copied: string[] = [];
    spyOn(navigator.clipboard, 'writeText').mockImplementation(async (text: string) => {
        copied.push(text);
    });
    const { container, unmount } = await renderInDocument(
        createElement(AttendeeList, { attendees, organizer, remaining }),
    );
    await beforeClick();
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Copy emails"]')?.click());
    await unmount();
    return copied;
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

async function render(attendees: Attendee[]): Promise<string> {
    const { container, unmount } = await renderInDocument(createElement(AttendeeList, { attendees, organizer }));
    const text = container.textContent ?? '';
    await unmount();
    return text;
}

test('the organizer counts as an accepted guest', async () => {
    const text = await render([
        guest('ada@example.com', 'accepted'),
        guest('bob@example.com', 'pending'),
        guest('cy@example.com', 'pending'),
    ]);

    expect(text).toContain('2 accepted, 2 pending');
    expect(text).not.toContain('guests');
});

test('an organizer the file also lists as a guest counts once', async () => {
    const text = await render([guest('OLGA@example.com', 'accepted'), guest('bob@example.com', 'declined')]);

    expect(text).toContain('1 accepted, 1 declined');
    expect(text).not.toContain('guests');
});

test('an organizer the file lists as declined counts as declined', async () => {
    const text = await render([guest('olga@example.com', 'declined'), guest('bob@example.com', 'accepted')]);

    expect(text).toContain('1 accepted, 1 declined');
    expect(text).not.toContain('guests');
});

test('the organizer is matched by their stamp, so their own line under another address counts once', async () => {
    const { container, unmount } = await renderInDocument(
        createElement(AttendeeList, {
            attendees: [
                { ...guest('olga.old@example.com', 'declined'), ref: OLGA },
                { ...guest('anna@example.com', 'accepted'), ref: OLD_ANNA },
                { ...guest('ada@else.test', 'pending'), name: 'Ada Lovelace' },
            ],
            organizer: { email: 'olga@example.com', ref: OLGA },
        }),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    const text = container.textContent ?? '';
    await unmount();

    expect(text).toContain('1 accepted, 1 pending, 1 declined');
    expect(text).toContain('Olga Smit');
    expect(text).toContain('Anna Jansen (deleted)');
    expect(text).toContain('Ada Byron');
});

test("a line with no stamp is named by the viewer's card for its address, else by its own name", async () => {
    const { container, unmount } = await renderInDocument(
        createElement(AttendeeList, {
            attendees: [
                { ...guest('ada@else.test', 'pending'), name: 'Ada L.' },
                { ...guest('bo@else.test', 'pending'), name: 'Bo Smit' },
            ],
        }),
    );
    await settle();
    const text = container.textContent ?? '';
    await unmount();

    expect(text).toContain('Ada Byron');
    expect(text).not.toContain('Ada L.');
    expect(text).toContain('Bo Smit');
});

test('a line whose value is no address and has no name shows its value', async () => {
    const { container, unmount } = await renderInDocument(
        createElement(AttendeeList, { attendees: [guest('urn:uuid:room-12', 'pending')] }),
    );
    await settle();
    const text = container.textContent ?? '';
    await unmount();

    expect(text).toContain('urn:uuid:room-12');
});

test('a guest whose line spells the domain in xn-- reads with its letters, and is copied so', async () => {
    const zoe = guest('Zoe@xn--mnchen-3ya.de', 'pending');
    expect(await render([zoe])).toContain('zoe@münchen.de');
    expect(await copyEmails([zoe], settle)).toEqual(['zoe@münchen.de']);
});

test('Copy emails leaves out a guest whose stamp names a deleted account, as her address may be someone else now', async () => {
    const copied = await copyEmails(
        [
            { ...guest('olga@example.com', 'accepted'), ref: OLGA },
            { ...guest('anna@example.com', 'accepted'), ref: OLD_ANNA },
            guest('ada@else.test', 'pending'),
        ],
        settle,
    );

    expect(copied).toEqual(['olga@example.com, ada@else.test']);
});

test('Copy emails copies a stamped guest under her address today, not the one on her line', async () => {
    const copied = await copyEmails(
        [{ ...guest('olga.old@example.com', 'accepted'), ref: OLGA }, guest('ada@else.test', 'pending')],
        settle,
    );

    expect(copied).toEqual(['olga@example.com, ada@else.test']);
});

test('Copy emails copies the address a team-stamped line holds, as a team has no address of its own to look up', async () => {
    const copied = await copyEmails([guest('ada@else.test', 'pending')], settle, {
        email: 'support@example.com',
        ref: SUPPORT,
    });

    expect(copied).toEqual(['support@example.com, ada@else.test']);
});

test('Copy emails copies nothing while a stamped guest is still being looked up', async () => {
    const held = Promise.withResolvers<void>();
    lookupAnswers = held.promise;
    const copied = await copyEmails(
        [{ ...guest('olga@example.com', 'accepted'), ref: OLGA }, guest('ada@else.test', 'pending')],
        settle,
    );
    held.resolve();

    expect(asked).toContain(OLGA);
    expect(copied).toEqual([]);
});

test.each([
    [undefined, 'Emails copied to clipboard'],
    [15_000, '2 of 15,002 emails copied to clipboard'],
])('with %p guests left out, Copy emails says "%s"', async (remaining, message) => {
    const success = spyOn(toast, 'success');
    const copied = await copyEmails([guest('ada@else.test', 'pending')], settle, organizer, remaining);

    expect(copied).toEqual(['olga@example.com, ada@else.test']);
    expect(success.mock.calls).toEqual([[message]]);
});

test('guests left out are counted in the header, and under the listed ones once the list is open', async () => {
    const attendees = [guest('ada@example.com', 'accepted'), guest('bob@example.com', 'declined')];
    const { container, unmount } = await renderInDocument(
        createElement(AttendeeList, { attendees, organizer, remaining: 150 }),
    );
    const folded = container.textContent;
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click());
    const open = container.textContent;
    await unmount();

    // With no reply known of the others, no tally of the listed ones either.
    expect(folded).toBe('153 guests');
    expect(open).toEndWith('Declinedand 150 more guests');
});
