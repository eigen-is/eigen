// The away reply dialog keeps the dialog contract. It opens on the stored reply, a new one on today with no last day,
// and saves the days as the local midnights that start the first and end the last. A last day before the first, an
// empty message while the reply is on and a message over the limit are refused under their fields.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { toLocalDateString } from '@workspace/lib/calendar/calendar-utils';
import { AWAY_REPLY_HTML_MAX_LENGTH } from '@workspace/lib/constants/mail';
import type { AwayReply, UserSettingsView } from '@workspace/lib/types/settings';
import type { LightEditor } from '@workspace/ui/components/editor';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import type { ComponentProps } from 'react';

installHappyDom();

// The TipTap editor LightEditor hands its host.
type Editor = Parameters<NonNullable<ComponentProps<typeof LightEditor>['onReady']>>[0]['editor'];

const save = mock(async (_settings: UserSettingsView) => ({}));
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realSpace = { ...(await import('@workspace/lib/space')) };
mock.module('@workspace/lib/space', () => ({
    ...realSpace,
    useUpdateSpaceSettings: () => ({ mutateAsync: save }),
}));
afterAll(() => {
    mock.module('@workspace/lib/space', () => realSpace);
});

const { act, createElement, useState } = await import('react');
const { AwayReplyDialog } = await import('../../../components/space/away-reply-dialog');

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => save.mockClear());

const midnight = (day: string) => new Date(`${day}T00:00`).getTime();
const STORED: AwayReply = {
    on: true,
    since: 1,
    start: midnight('2027-01-04'),
    end: midnight('2027-01-09'),
    html: '<p>Back on Monday.</p>',
};

// The dialog under a parent that owns `open`, as the section does.
function Section({ reply }: { reply?: AwayReply }) {
    const [open, setOpen] = useState(true);
    return createElement(AwayReplyDialog, { open, onOpenChange: setOpen, reply });
}

const render = async (reply?: AwayReply) => {
    ({ unmount } = await renderInDocument(createElement(Section, { reply })));
};
const clickSave = () =>
    act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Save')?.click());
const fieldErrors = () => [...document.querySelectorAll('[data-slot="field-error"]')].map((e) => e.textContent);
const saved = () => save.mock.calls.map(([settings]) => settings.email?.awayReply);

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

test('the away reply keeps the dialog contract', async () => {
    await expectFormContract({
        kind: 'dialog',
        render: () => createElement(Section, { reply: STORED }),
        submitLabel: 'Save',
        firstField: 'Message',
        onSubmit: save,
        makeChanged: () => typeMessage(' See you.'),
        makeInvalid: () => type('Last day (optional)', '2027-01-01'),
        invalidField: 'Last day (optional)',
    });
});

test('opens on the stored days, the last one the day before the end', async () => {
    await render(STORED);
    expect(field('First day')).toHaveProperty('value', '2027-01-04');
    expect(field('Last day (optional)')).toHaveProperty('value', '2027-01-08');
    expect(field('Send an away reply').getAttribute('aria-checked')).toBe('true');
});

test('a new reply starts today, and Save sends it on from local midnight', async () => {
    await render();
    const today = toLocalDateString(new Date());
    expect(field('First day')).toHaveProperty('value', today);
    expect(field('Last day (optional)')).toHaveProperty('value', '');

    await act(async () => field('Send an away reply').click());
    await type('Last day (optional)', '2099-03-31');
    await typeMessage('Away for a while.');
    await clickSave();
    expect(saved()).toEqual([
        { on: true, start: midnight(today), end: midnight('2099-04-01'), html: '<p>Away for a while.</p>' },
    ]);
});

test('a cleared last day saves no end', async () => {
    await render(STORED);
    await type('Last day (optional)', '');
    await clickSave();
    expect(saved()).toEqual([{ on: true, start: STORED.start, end: null, html: STORED.html }]);
});

test('a last day before the first is refused under it', async () => {
    await render(STORED);
    await type('Last day (optional)', '2027-01-03');
    await clickSave();
    expect(fieldErrors()).toEqual(['The last day is before the first']);
    expect(save).not.toHaveBeenCalled();
});

test('turning it on with no message is refused, and off it saves without one', async () => {
    await render();
    await act(async () => field('Send an away reply').click());
    await clickSave();
    expect(fieldErrors()).toEqual(['Write the message people get']);
    expect(save).not.toHaveBeenCalled();

    await act(async () => field('Send an away reply').click());
    await type('Last day (optional)', '2099-01-01');
    await clickSave();
    expect(save).toHaveBeenCalledTimes(1);
});

test('a message over the limit is refused, with the limit', async () => {
    await render(STORED);
    await typeMessage('a'.repeat(AWAY_REPLY_HTML_MAX_LENGTH));
    await clickSave();
    expect(fieldErrors()).toEqual(['Shorten the message to 20,000 characters, formatting included']);
    expect(save).not.toHaveBeenCalled();
});
