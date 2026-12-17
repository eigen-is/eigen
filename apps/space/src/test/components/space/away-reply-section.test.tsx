// The Away reply section says how the reply stands, and shows its days, message and Save only while the switch is on.
// Turning it on starts today and waits for Save; turning it off works at once. The form keeps the page contract, saves
// the days as the local midnights that start the first and end the last, and only the fields that changed. A last day
// before the first or in the past, an empty message and one over the limit are refused under their fields.
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { getSpaceAwayReplyUrl } from '@workspace/lib/api';
import { toLocalDateString } from '@workspace/lib/calendar/calendar-utils';
import { AWAY_REPLY_HTML_MAX_LENGTH } from '@workspace/lib/constants/mail';
import { formatDayMonth } from '@workspace/lib/date';
import type { AwayReply, UserSettingsView } from '@workspace/lib/types/settings';
import type { LightEditor } from '@workspace/ui/components/editor';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import type { ComponentProps } from 'react';

installHappyDom();

// The TipTap editor LightEditor hands its host.
type Editor = Parameters<NonNullable<ComponentProps<typeof LightEditor>['onReady']>>[0]['editor'];

const save = mock(async (_reply: AwayReply) => ({}));
const update = mock((_settings: UserSettingsView) => {});

// The stored reply as the settings query gives it, which a test changes to play a refetch.
let reply: AwayReply | undefined;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};
const arrives = (next: AwayReply) =>
    act(async () => {
        reply = next;
        for (const listener of listeners) listener();
    });

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realSpace = { ...(await import('@workspace/lib/space')) };
mock.module('@workspace/lib/space', () => ({
    ...realSpace,
    useSpaceSettings: () => ({
        data: { email: { awayReply: useSyncExternalStore(subscribe, () => reply) } },
        isError: false,
    }),
    useSaveAwayReply: () => ({ mutateAsync: save }),
    useUpdateSpaceSettings: () => ({ mutate: update }),
}));
afterAll(() => {
    mock.module('@workspace/lib/space', () => realSpace);
});

const { act, createElement, useSyncExternalStore } = await import('react');
const router = await import('@tanstack/react-router');
const { AwayReplySection } = await import('../../../components/space/away-reply-section');

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    save.mockClear();
    update.mockClear();
});

const DAY = 24 * 60 * 60 * 1000;
const midnight = (day: string) => new Date(`${day}T00:00`).getTime();
// Far enough away that the last day stays to come.
const STORED: AwayReply = {
    on: true,
    start: midnight('2098-01-04'),
    end: midnight('2098-01-09'),
    html: '<p>Back on Monday.</p>',
};

async function render(stored?: AwayReply) {
    reply = stored;
    const root = router.createRootRoute({ component: () => createElement(AwayReplySection) });
    const memory = router.createRouter({
        routeTree: root,
        history: router.createMemoryHistory({ initialEntries: ['/'] }),
    });
    await memory.load();
    ({ unmount } = await renderInDocument(createElement(router.RouterProvider, { router: memory })));
}

const toggle = () => act(async () => field('Send an away reply').click());
const isOn = () => field('Send an away reply').getAttribute('aria-checked') === 'true';
const saveButton = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Save');
const clickSave = () => act(async () => saveButton()?.click());
const fieldErrors = () => [...document.querySelectorAll('[data-slot="field-error"]')].map((e) => e.textContent);
const saved = () => save.mock.calls.map(([change]) => change);

// Tiptap hangs its editor on the editable element.
const editor = (): Editor => {
    const editable: (HTMLElement & { editor?: Editor }) | null = document.querySelector('.ProseMirror');
    if (!editable?.editor) throw new Error('no message editor');
    return editable.editor;
};
const typeMessage = (text: string) =>
    act(async () => {
        editor().chain().focus('end').insertContent(text).run();
    });

test('the away reply keeps the page contract', async () => {
    reply = STORED;
    await expectFormContract({
        kind: 'page',
        render: () => createElement(AwayReplySection),
        submitLabel: 'Save',
        firstField: 'Message',
        except: { focus: 'other settings stand above it, so a focus would scroll the page past them' },
        onSubmit: save,
        makeChanged: () => typeMessage(' See you.'),
        makeInvalid: () => type('Last day (optional)', '2098-01-01'),
        invalidField: 'Last day (optional)',
    });
});

test('says how the reply stands, and shows the form only while it is on', async () => {
    const now = Date.now();
    const day = (time: number) => formatDayMonth(new Date(time), { weekday: 'short' });
    const cases: [AwayReply | undefined, string | undefined, boolean][] = [
        [undefined, undefined, false],
        [{ on: false, end: now + DAY }, undefined, false],
        [{ on: true }, 'Your away reply is on.', true],
        [{ on: true, end: now + 3 * DAY }, `Your away reply is on until ${day(now + 2 * DAY)}.`, true],
        [{ on: true, start: now + DAY }, `Your away reply starts on ${day(now + DAY)}.`, true],
        [{ on: true, end: now - DAY }, `Your away reply ended on ${day(now - 2 * DAY)}.`, false],
    ];
    for (const [stored, sentence, on] of cases) {
        await render(stored);
        expect(document.querySelector('section > p')?.textContent).toBe(sentence);
        expect(isOn()).toBe(on);
        expect(saveButton() !== undefined).toBe(on);
        await unmount();
    }
});

test('opens on the stored days, the last one the day before the end', async () => {
    await render(STORED);
    expect(field('First day')).toHaveProperty('value', '2098-01-04');
    expect(field('Last day (optional)')).toHaveProperty('value', '2098-01-08');
    expect(editor().getHTML()).toBe('<p>Back on Monday.</p>');
    expect(document.activeElement).toBe(document.body);
});

test('turning it on starts today and waits for Save', async () => {
    await render();
    await toggle();
    const today = toLocalDateString(new Date());
    expect(field('First day')).toHaveProperty('value', today);
    expect(field('Last day (optional)')).toHaveProperty('value', '');

    await type('Last day (optional)', '2099-03-31');
    await typeMessage('Away for a while.');
    expect(save).not.toHaveBeenCalled();
    await clickSave();
    expect(saved()).toEqual([
        { on: true, start: midnight(today), end: midnight('2099-04-01'), html: '<p>Away for a while.</p>' },
    ]);
    expect(update).not.toHaveBeenCalled();
});

test.each([
    ['off', false],
    ['ended', true],
])('turning on one that is %s moves past days to today and keeps the message', async (_case, on) => {
    await render({ ...STORED, on, start: midnight('2020-01-04'), end: midnight('2020-01-09') });
    await toggle();
    const today = toLocalDateString(new Date());
    expect(field('First day')).toHaveProperty('value', today);
    expect(field('Last day (optional)')).toHaveProperty('value', '');
    await clickSave();
    expect(saved()).toEqual([{ on: true, start: midnight(today), end: null }]);
});

test('turning on one with days to come keeps them', async () => {
    await render({ ...STORED, on: false });
    await toggle();
    await clickSave();
    expect(saved()).toEqual([{ on: true }]);
});

test('turning it off works at once, also before a Save has arrived', async () => {
    await render(STORED);
    await toggle();
    expect(update.mock.calls).toEqual([[{ email: { awayReply: { on: false } } }]]);
    await arrives({ ...STORED, on: false });
    expect(saveButton()).toBeUndefined();

    await toggle();
    await clickSave();
    await toggle();
    expect(saveButton()).toBeUndefined();
    expect(update).toHaveBeenCalledTimes(2);
});

test("the link in Mail's line scrolls here once the settings have loaded, and no other visit does", async () => {
    const scroll = spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {});
    try {
        await render(STORED);
        expect(scroll).not.toHaveBeenCalled();
        await unmount();
        window.location.hash = new URL(getSpaceAwayReplyUrl(), 'http://localhost').hash;
        await render(STORED);
        expect(scroll.mock.contexts).toEqual([document.querySelector('section')?.parentElement]);
    } finally {
        window.location.hash = '';
        scroll.mockRestore();
    }
});

test.each([
    ['Last day (optional)', { end: null }],
    ['First day', { start: null }],
])('a cleared %s saves no day, and leaves the rest alone', async (label, change) => {
    await render(STORED);
    await type(label, '');
    await clickSave();
    expect(saved()).toEqual([change]);
});

// A day read in another time zone would move.
test('a corrected message saves the message alone, and a clean Save sends nothing', async () => {
    await render(STORED);
    await clickSave();
    expect(save).not.toHaveBeenCalled();
    await typeMessage(' See you.');
    await clickSave();
    expect(saved()).toEqual([{ html: '<p>Back on Monday. See you.</p>' }]);
});

test('a day saved here follows one saved later in another tab', async () => {
    await render(STORED);
    await type('Last day (optional)', '2098-02-01');
    await clickSave();
    await arrives({ ...STORED, end: midnight('2098-02-02') });
    await arrives({ ...STORED, end: midnight('2098-03-02') });
    expect(field('Last day (optional)')).toHaveProperty('value', '2098-03-01');
});

// The end, a midnight further east, is a minute away, so its last day reads as yesterday here.
test('on the last day a message corrected further west still saves', async () => {
    await render({ ...STORED, start: null, end: Date.now() + 60_000 });
    await typeMessage(' See you.');
    await clickSave();
    expect(fieldErrors()).toEqual([]);
    expect(saved()).toEqual([{ html: '<p>Back on Monday. See you.</p>' }]);
});

test('a save that arrives keeps what was typed meanwhile, and a turn off in another tab turns it off here', async () => {
    await render({ ...STORED, on: false });
    await toggle();
    await clickSave();
    await typeMessage(' See you.');
    await arrives(STORED);
    expect(isOn()).toBe(true);
    await clickSave();
    expect(saved()).toEqual([{ on: true }, { html: '<p>Back on Monday. See you.</p>' }]);

    await arrives({ ...STORED, on: false });
    expect(isOn()).toBe(false);
    expect(saveButton()).toBeUndefined();
});

test.each([
    ['2098-01-03', 'The last day is before the first'],
    ['2020-01-03', 'The last day has passed'],
])('a last day of %s is refused under it', async (lastDay, problem) => {
    await render(STORED);
    if (lastDay < '2098') await type('First day', '');
    await type('Last day (optional)', lastDay);
    await clickSave();
    expect(fieldErrors()).toEqual([problem]);
    expect(save).not.toHaveBeenCalled();
});

test('no message is refused, and so is one over the limit', async () => {
    await render();
    await toggle();
    await clickSave();
    expect(fieldErrors()).toEqual(['Add a message']);
    await typeMessage('a'.repeat(AWAY_REPLY_HTML_MAX_LENGTH));
    await clickSave();
    expect(fieldErrors()).toEqual(['Shorten the message to 20,000 characters, formatting included']);
    expect(save).not.toHaveBeenCalled();
});
