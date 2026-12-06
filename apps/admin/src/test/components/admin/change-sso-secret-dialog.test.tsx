// Change client secret keeps the dialog contract, takes the new secret in a password field and sends it for its
// provider. A secret of only spaces says so under the field and is not sent.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const changeSecret = mock(async (_clientSecret: string) => {});
const providers: string[] = [];
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realSettings = { ...(await import('@workspace/lib/settings')) };
mock.module('@workspace/lib/settings', () => ({
    ...realSettings,
    useChangeSsoClientSecret: (providerId: string) => {
        providers.push(providerId);
        return { mutateAsync: changeSecret, isPending: false };
    },
}));
afterAll(() => {
    mock.module('@workspace/lib/settings', () => realSettings);
});

const { act, createElement, useState } = await import('react');
const { ChangeSsoSecretDialog } = await import('../../../components/admin/change-sso-secret-dialog');

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    changeSecret.mockClear();
    providers.length = 0;
});

// The dialog under a parent that owns `open`, as the provider's toolbar does.
function Toolbar() {
    const [open, setOpen] = useState(true);
    return createElement(ChangeSsoSecretDialog, { open, onOpenChange: setOpen, providerId: 'sso-1' });
}

const save = () =>
    act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Save')?.click());

test('Change client secret keeps the dialog contract', async () => {
    await expectFormContract({
        kind: 'dialog',
        render: () => createElement(Toolbar),
        submitLabel: 'Save',
        firstField: 'Client secret',
        onSubmit: changeSecret,
        makeChanged: () => type('Client secret', 'n3w'),
        makeInvalid: () => type('Client secret', '   '),
        invalidField: 'Client secret',
    });
});

test('Save sends the new secret for its provider, and the dialog closes', async () => {
    ({ unmount } = await renderInDocument(createElement(Toolbar)));
    expect(field('Client secret').getAttribute('type')).toBe('password');
    expect(field('Client secret').getAttribute('autocomplete')).toBe('new-password');
    await type('Client secret', 'n3w');
    await save();
    expect(providers.at(-1)).toBe('sso-1');
    expect(changeSecret.mock.calls).toEqual([['n3w']]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});
