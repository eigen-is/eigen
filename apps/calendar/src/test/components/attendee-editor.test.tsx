// A guest's Remove button shows to a mouse user on the row's hover only, and Tab reaches it and shows it. A guest added
// by address, in the field a screen reader names Guests, takes their name from the user's contacts, and an address
// nobody knows is stored with no name at all. Inviting yourself, or a guest already on the list, is refused under the
// field, with no toast. A member picked for the address of a guest stamped with someone else replaces that guest.
import { afterAll, expect, mock, spyOn, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { Attendee } from '@workspace/lib/types/calendar';
import type { Contact, ContactSuggestion } from '@workspace/lib/types/contact';
import { type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { expectKeyboardReveal } from '@workspace/ui/test/hover-reveal';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import { toast } from 'sonner';

installHappyDom();

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realContacts = { ...(await import('@workspace/lib/contacts')) };
const grace: Contact = {
    id: 'grace',
    etag: '',
    firstName: 'Grace',
    lastName: 'Hopper',
    email: ['Grace@example.com'],
    phone: [],
};
let suggestions: ContactSuggestion[] = [];
const user = { email: 'Me@example.com' };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => ({ user }) }));
mock.module('@workspace/lib/contacts', () => ({
    ...realContacts,
    useContacts: () => ({ data: [grace] }),
    useContactSuggestions: () => ({ suggestions, isLoading: false }),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/contacts', () => realContacts);
});

const toastInfo = spyOn(toast, 'info');
afterAll(() => toastInfo.mockRestore());

const { act, createElement } = await import('react');
const { AttendeeEditor, useGuestInput } = await import('../../components/attendee-editor');

// The editor with the field its dialog owns, as New event and Edit event hold it.
function Editor({ attendees, onChange }: { attendees: Attendee[]; onChange: (attendees: Attendee[]) => void }) {
    const input = useGuestInput({ attendees, onChange });
    return createElement(AttendeeEditor, { attendees, onChange, input });
}

test("a guest's Remove button shows on the row's hover only, and Tab reaches and shows it", async () => {
    const attendees = [{ email: 'ada@example.org', status: 'pending' as const, role: 'required' as const }];
    await renderInDocument(createElement(Editor, { attendees, onChange: () => {} }));
    const remove = document.querySelector('button[aria-label="Remove ada@example.org"]');
    if (!remove) throw new Error('the guest has no Remove button');
    expectKeyboardReveal(remove);
});

// Types an address into the field labelled Guests and presses its + button, and answers the guest list the editor hands back.
async function addGuest(typed: string, attendees: Attendee[] = []): Promise<Attendee[]> {
    let added: Attendee[] = [];
    await renderInDocument(
        createElement(Editor, {
            attendees,
            onChange: (attendees) => {
                added = attendees;
            },
        }),
    );
    const label = [...document.querySelectorAll('label')].find((each) => each.textContent === 'Guests');
    const input = document.querySelector<HTMLInputElement>(`input#${label?.htmlFor}`);
    const add = document.querySelector<HTMLButtonElement>('button[aria-label="Add"]');
    if (!input || !add) throw new Error('the editor drew no guest field');
    await type(input, typed);
    await act(async () => add.click());
    return added;
}

test('a typed address nobody knows is stored with no name, so the guest reads as the address', async () => {
    expect(await addGuest('erin.west@example.com')).toEqual([
        { email: 'erin.west@example.com', name: undefined, status: 'pending', role: 'required' },
    ]);
});

test("a typed address of one of the user's contacts is stored with the contact's name", async () => {
    expect(await addGuest('grace@example.com')).toEqual([
        { email: 'grace@example.com', name: 'Grace Hopper', status: 'pending', role: 'required' },
    ]);
});

test('a name typed beside the address is the one stored', async () => {
    expect(await addGuest('Amazing Grace <grace@example.com>')).toEqual([
        { email: 'grace@example.com', name: 'Amazing Grace', status: 'pending', role: 'required' },
    ]);
});

test('inviting yourself adds no guest, keeps the address and says why under the field, with no toast', async () => {
    expect(await addGuest('me@example.com')).toEqual([]);
    const input = document.querySelector<HTMLInputElement>('input#attendee-input');
    const message = document.querySelector('[data-slot="field-error"]');
    expect(input?.value).toBe('me@example.com');
    expect(input?.getAttribute('aria-invalid')).toBe('true');
    expect(message?.textContent).toBe('You cannot invite yourself');
    expect(toastInfo).not.toHaveBeenCalled();
});

test('a guest already on the list is refused under the field, and the list stays as it was', async () => {
    const ada: Attendee = { email: 'ada@example.org', status: 'pending', role: 'required' };
    expect(await addGuest('Ada@example.org', [ada])).toEqual([]);
    const message = document.querySelector('[data-slot="field-error"]');
    expect(message?.textContent).toBe('ada@example.org is already in the list');
});

// A line a phone wrote keeps its spelling, or the save would write it again.
const zoe: Attendee = { email: 'Zoe@xn--mnchen-3ya.de', status: 'accepted', role: 'required' };

test('a guest on the event in another spelling is refused, and reads with the letters of her domain', async () => {
    expect(await addGuest('zoe@münchen.de', [zoe])).toEqual([]);
    const message = document.querySelector('[data-slot="field-error"]');
    expect(message?.textContent).toBe('zoe@münchen.de is already in the list');
    expect(document.querySelector('button[aria-label="Remove zoe@münchen.de"]')).not.toBeNull();
});

test('another guest added sends the lines that are there back as they were', async () => {
    expect(await addGuest('bob@example.org', [zoe])).toEqual([
        zoe,
        { email: 'bob@example.org', status: 'pending', role: 'required' },
    ]);
});

test('your own address is yours in either spelling of its domain', async () => {
    user.email = 'me@xn--mnchen-3ya.de';
    expect(await addGuest('me@münchen.de')).toEqual([]);
    user.email = 'Me@example.com';
    expect(document.querySelector('[data-slot="field-error"]')?.textContent).toBe('You cannot invite yourself');
});

// Types into the guest field and picks the one suggestion, and answers the guest list the editor hands back.
async function pickGuest(picked: ContactSuggestion, attendees: Attendee[]): Promise<Attendee[]> {
    suggestions = [picked];
    let added: Attendee[] = [];
    await renderInDocument(
        createElement(Editor, {
            attendees,
            onChange: (attendees) => {
                added = attendees;
            },
        }),
    );
    const input = document.querySelector<HTMLInputElement>('input#attendee-input');
    if (!input) throw new Error('the editor drew no guest field');
    await type(input, 'anna');
    await act(async () => {
        document.querySelector('li')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });
    return added;
}

const OLD_ANNA = testRef('oldanna'.padEnd(32, '0'));
const NEW_ANNA = testRef('newanna'.padEnd(32, '0'));
const anna = (ref: typeof NEW_ANNA): Attendee => ({
    email: 'anna@example.org',
    status: 'pending',
    role: 'required',
    ref,
});
const newAnna: ContactSuggestion = {
    kind: 'team',
    id: 'anna@example.org',
    displayName: 'Anna de Boer',
    email: 'anna@example.org',
    teamId: 't',
    ref: NEW_ANNA,
};

test('a member picked for the address of a guest stamped with someone else replaces that guest', async () => {
    const ada: Attendee = { email: 'ada@example.org', status: 'pending', role: 'required' };
    expect(await pickGuest(newAnna, [anna(OLD_ANNA), ada])).toEqual([
        ada,
        { email: 'anna@example.org', name: 'Anna de Boer', status: 'pending', role: 'required', ref: NEW_ANNA },
    ]);
    expect(document.querySelector('[data-slot="field-error"]')).toBeNull();
});

test('a member picked replaces a former one whose line spells the address another way', async () => {
    const picked: ContactSuggestion = { ...newAnna, email: 'anna@münchen.de' };
    expect(await pickGuest(picked, [{ ...anna(OLD_ANNA), email: 'Anna@xn--mnchen-3ya.de' }])).toEqual([
        { email: 'anna@münchen.de', name: 'Anna de Boer', status: 'pending', role: 'required', ref: NEW_ANNA },
    ]);
});

test('a member picked who is on the list already is refused under the field', async () => {
    expect(await pickGuest(newAnna, [anna(NEW_ANNA)])).toEqual([]);
    const message = document.querySelector('[data-slot="field-error"]');
    expect(message?.textContent).toBe('anna@example.org is already in the list');
});
