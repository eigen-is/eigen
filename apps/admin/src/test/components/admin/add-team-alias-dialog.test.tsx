// Add extra address keeps the dialog contract and adds the typed name on the mail domain. A name no extra address may
// have, or one the team already has, is refused under the field before anything is sent. An address the server finds
// taken is refused there too, with the typed text kept, until other text is typed.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { AppError } from '@workspace/lib/api-error';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const add = mock(async (_address: string) => {});
// The hook's own test pins which failure is a taken address; here it is this one.
const TAKEN = 'This address is already in use';
const takenAddress = new AppError({ status: 409, error: { status: 409, value: TAKEN } });
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realTeam = { ...(await import('@workspace/lib/team')) };
mock.module('@workspace/lib/team', () => ({
    ...realTeam,
    useAddTeamAlias: () => useMutation({ mutationFn: (address: string) => add(address) }),
    isTeamAddressTaken: (error: unknown) => error === takenAddress,
}));
afterAll(() => {
    mock.module('@workspace/lib/team', () => realTeam);
});

const { act, createElement, useState } = await import('react');
const { useMutation } = await import('@tanstack/react-query');
const { AddTeamAliasDialog } = await import('../../../components/admin/add-team-alias-dialog');

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => add.mockClear());

// The dialog under a parent that owns `open`, as the section does.
function Section() {
    const [open, setOpen] = useState(true);
    return createElement(AddTeamAliasDialog, {
        open,
        onOpenChange: setOpen,
        teamId: 't1',
        mailDomain: 'test.eigen.is',
        teamAddresses: ['sales@test.eigen.is', 'contact@test.eigen.is'],
    });
}

const clickAdd = () =>
    act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Add')?.click());
const fieldError = () => document.querySelector('[data-slot="field-error"]')?.textContent;

test('Add extra address keeps the dialog contract', async () => {
    await expectFormContract({
        kind: 'dialog',
        render: () => createElement(Section),
        submitLabel: 'Add',
        firstField: 'Address',
        onSubmit: add,
        makeChanged: () => type('Address', 'press'),
        makeInvalid: () => type('Address', '   '),
        invalidField: 'Address',
    });
});

test('Add sends the typed name on the mail domain, and the dialog closes', async () => {
    ({ unmount } = await renderInDocument(createElement(Section)));
    await type('Address', ' Press ');
    await clickAdd();
    expect(add.mock.calls).toEqual([['press@test.eigen.is']]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test.each([
    ['', 'Add an address'],
    ['admin', 'This address is reserved'],
    ['press@test.eigen.is', 'Enter only the part before the @'],
    ['contact', 'The team already has this address'],
    [' Contact ', 'The team already has this address'],
])('"%s" is refused under the field, and nothing is sent', async (typed, message) => {
    ({ unmount } = await renderInDocument(createElement(Section)));
    await type('Address', typed);
    await clickAdd();
    expect(fieldError()).toBe(message);
    expect(add).not.toHaveBeenCalled();
});

test('a taken address says so under the field and keeps the text, until other text is typed', async () => {
    add.mockImplementationOnce(async () => {
        throw takenAddress;
    });
    ({ unmount } = await renderInDocument(createElement(Section)));
    await type('Address', 'press');
    await clickAdd();
    // A mutation's error reaches the form through a timer, after the click's own work is done.
    await waitUntil(() => fieldError() === TAKEN, 'the refusal');
    expect(field('Address')).toHaveProperty('value', 'press');
    await type('Address', 'media');
    await waitUntil(() => fieldError() === undefined, 'the refusal to go');
    await clickAdd();
    expect(add.mock.calls.at(-1)).toEqual(['media@test.eigen.is']);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});
