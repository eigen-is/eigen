// A people field says whether it holds typed text, so its form counts that text as a change, and commits that text on
// the form's Save: the person added is returned, so the form saves them in the same submit, or the reason they are
// refused is returned and shown. A person already in the
// list is refused the same way in every field, with no host of its own deciding.
import { afterEach, expect, mock, test } from 'bun:test';
import type { ContactSuggestion } from '@workspace/lib/types/contact';
import type { Reference } from '@workspace/lib/types/owner';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const realContacts = await import('@workspace/lib/contacts');
mock.module('@workspace/lib/contacts', () => ({ ...realContacts, useContacts: () => ({ data: [] }) }));

const { emailReference } = await import('@workspace/lib/types/owner');
const { act, createElement } = await import('react');
const { useContactInput } = await import('../../../components/contacts/use-contact-input');

let unmount = async () => {};
afterEach(() => unmount());

const onAdd = mock((_contact: { email: string; displayName?: string; ref?: Reference }) => undefined);

async function mount(listed: readonly string[] = []) {
    onAdd.mockClear();
    const hook: { current?: ReturnType<typeof useContactInput> } = {};
    function Harness() {
        hook.current = useContactInput({ listed, onAdd });
        return null;
    }
    ({ unmount } = await renderInDocument(createElement(Harness)));
    const current = () => {
        if (!hook.current) throw new Error('hook has not rendered');
        return hook.current;
    };
    return {
        current,
        type: (value: string) => act(async () => current().handleChange(value)),
        pick: (suggestion: ContactSuggestion) => act(async () => current().pick(suggestion)),
        commit: async () => {
            let committed: ReturnType<ReturnType<typeof useContactInput>['commitTyped']> | undefined;
            await act(async () => {
                committed = current().commitTyped();
            });
            return committed;
        },
    };
}

test('hasText says whether the field holds typed text', async () => {
    const field = await mount();
    expect(field.current().hasText).toBe(false);
    await field.type('  ');
    expect(field.current().hasText).toBe(false);
    await field.type('ada@');
    expect(field.current().hasText).toBe(true);
});

test('a picked contact or member is taken with the reference, and the host judges the address', async () => {
    const field = await mount();
    await field.pick({ kind: 'personal', id: 'c1', displayName: 'Bob', email: 'Bob@mailhost' });
    const ref = emailReference('ada@example.org');
    await field.pick({ kind: 'personal', id: 'c2', displayName: 'Ada', email: 'Ada@Example.org', ref });
    await field.pick({ kind: 'personal', id: 'c3', displayName: 'Zoe', email: 'Zoe@xn--mnchen-3ya.de' });
    expect(onAdd.mock.calls).toEqual([
        [{ email: 'bob@mailhost', displayName: 'Bob', ref: undefined }],
        [{ email: 'ada@example.org', displayName: 'Ada', ref }],
        [{ email: 'zoe@münchen.de', displayName: 'Zoe', ref: undefined }],
    ]);
});

test('commitTyped adds the typed person, returns them and empties the field', async () => {
    const field = await mount();
    await field.type('Ada@Example.org');
    expect(await field.commit()).toEqual({ added: { email: 'ada@example.org', displayName: undefined } });
    expect(onAdd.mock.calls).toEqual([[{ email: 'ada@example.org', displayName: undefined }]]);
    expect([field.current().value, field.current().hasText, field.current().error]).toEqual(['', false, undefined]);
});

test('commitTyped on an empty field adds nobody and refuses nothing', async () => {
    const field = await mount();
    expect(await field.commit()).toEqual({});
    expect(onAdd).not.toHaveBeenCalled();
});

test('commitTyped returns and shows the reason it refuses, and keeps the text', async () => {
    const field = await mount();
    await field.type('ada@');
    expect(await field.commit()).toEqual({ refused: 'Enter a valid email address' });
    expect([field.current().value, field.current().error]).toEqual(['ada@', 'Enter a valid email address']);
});

test.each([
    ['Ada@example.org', 'ada@example.org', 'ada@example.org'],
    ['zoe@xn--mnchen-3ya.de', 'zoe@münchen.de', 'zoe@münchen.de'],
    ['zoe@münchen.de', 'zoe@xn--mnchen-3ya.de', 'zoe@münchen.de'],
])('with %s in the list, %s is refused as already there', async (listed, typed, shown) => {
    const field = await mount([listed]);
    await field.type(typed);
    expect(await field.commit()).toEqual({ refused: `${shown} is already in the list` });
    expect(field.current().error).toBe(`${shown} is already in the list`);
    expect(onAdd).not.toHaveBeenCalled();
});
