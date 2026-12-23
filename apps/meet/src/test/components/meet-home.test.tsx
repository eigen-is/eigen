// Meet's start page: only the link of a call on this server opens, whatever is pasted, and New makes a meeting for
// later, whose link it shows, or for now, which skips "Ready to join?", or opens Calendar's New event with a call.

import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clickRow, menuRows } from '@workspace/ui/test/menu-rows';
import { pressTrigger } from '@workspace/ui/test/pointer-press';
import { pressEnter } from '@workspace/ui/test/press-enter';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

const previousUrl = process.env.VITE_APP_MEET_URL;
process.env.VITE_APP_MEET_URL = 'http://localhost:3000/meet';
installHappyDom();

const openCall = mock((_meeting: unknown): void => {});
const made: unknown[] = [];
const createMeeting = {
    isPending: false,
    mutate: (body: unknown, { onSuccess }: { onSuccess: (meeting: { id: string }) => void }) => {
        made.push(body);
        onSuccess({ id: 'new' });
    },
};
const realCall = { ...(await import('@workspace/lib/call')) };
mock.module('@workspace/lib/call', () => ({ ...realCall, openCall, useCreateMeeting: () => createMeeting }));
afterAll(() => {
    mock.module('@workspace/lib/call', () => realCall);
    if (previousUrl === undefined) delete process.env.VITE_APP_MEET_URL;
    else process.env.VITE_APP_MEET_URL = previousUrl;
});

const { act, useState } = await import('react');
const { JoinDialog, MeetSidebar } = await import('../../components/meet-home');
const { takeInstantMark } = await import('../../lib/visitor');

beforeEach(() => {
    createMeeting.isPending = false;
    openCall.mockClear();
    made.length = 0;
});
afterEach(() => sessionStorage.clear());

const text = () => document.body.textContent ?? '';
const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label);
const sidebar = () => renderInDocument(<MeetSidebar ownerId="anna" condensed={false} />);

async function join(link: string) {
    const { unmount } = await sidebar();
    await pickFromNew('Join with a link');
    await type('Meeting link', link);
    await act(async () => pressEnter(field('Meeting link')));
    return unmount;
}

test('the link of a call on this server opens it, and anything else says that it is none', async () => {
    const unmount = await join('  http://localhost:3000/meet/anna/weekly?from=mail  ');
    expect(openCall.mock.calls).toEqual([[{ ownerId: 'anna', meetingId: 'weekly' }]]);
    await unmount();
    openCall.mockClear();
    await join('https://evil.example/meet/anna/weekly');
    expect(openCall).not.toHaveBeenCalled();
    expect(text()).toContain("That isn't a link of a meeting on this server");
});

test('the dialog for a link keeps the rules of every form', async () => {
    function Opened() {
        const [open, setOpen] = useState(true);
        return <JoinDialog open={open} onOpenChange={setOpen} />;
    }
    await expectFormContract({
        kind: 'dialog',
        savesAtOnce: true,
        render: () => <Opened />,
        submitLabel: 'Join',
        firstField: 'Meeting link',
        onSubmit: openCall,
        makeChanged: () => type('Meeting link', 'http://localhost:3000/meet/anna/weekly'),
        makeInvalid: () => type('Meeting link', 'weekly'),
        invalidField: 'Meeting link',
    });
});

async function pickFromNew(label: string) {
    const trigger = button('New');
    if (!trigger) throw new Error('no New button');
    await pressTrigger(trigger);
    expect(menuRows()).toEqual([
        'Create a meeting for later',
        'Start an instant meeting',
        'Schedule in Calendar',
        'Join with a link',
    ]);
    await clickRow(label);
}

test('New stays closed while a meeting is being made', async () => {
    createMeeting.isPending = true;
    await sidebar();
    // Its spinner has a text of its own.
    const trigger = document.querySelector<HTMLElement>('button[aria-busy]');
    if (!trigger) throw new Error('no New button');
    await pressTrigger(trigger);
    expect(menuRows()).toEqual([]);
});

test('a meeting for later shows its link and opens nothing', async () => {
    await sidebar();
    await pickFromNew('Create a meeting for later');
    await waitUntil(() => text().includes("Here's your joining information"), 'the dialog');
    expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')?.value).toBe(
        'http://localhost:3000/meet/anna/new',
    );
    expect(made).toEqual([{ title: '', access: 'trusted' }]);
    expect(openCall).not.toHaveBeenCalled();
});

test('an instant meeting opens at once, and only the tab knows that it is one', async () => {
    await sidebar();
    await pickFromNew('Start an instant meeting');
    const meeting = { ownerId: 'anna', meetingId: 'new' };
    expect(openCall.mock.calls).toEqual([[meeting]]);
    expect(takeInstantMark(meeting)).toBe(true);
    expect(takeInstantMark(meeting)).toBe(false);
});

test("Schedule in Calendar is a link to Calendar's New event with a call, in this tab", async () => {
    await sidebar();
    await pressTrigger(button('New') ?? document.body);
    const row = [...document.querySelectorAll('a[role="menuitem"]')].find(
        (r) => r.textContent === 'Schedule in Calendar',
    );
    expect([row?.getAttribute('href'), row?.getAttribute('target')]).toEqual(['/?new=call', null]);
    expect(made).toEqual([]);
});
