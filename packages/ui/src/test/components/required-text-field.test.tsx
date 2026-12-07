// A required field says nothing while the form is fresh, shows its message under it once Save was pressed with it
// blank, and shows a reason from elsewhere, such as a taken name, the same way. A description shows inside the field.
// Password managers stay out of it unless the caller names its autocomplete.
import { afterEach, expect, test } from 'bun:test';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { act, useState } = await import('react');
const { FormShell } = await import('../../components/form-shell');
const { RequiredTextField } = await import('../../components/required-text-field');
const { field, type } = await import('../form-contract');

let unmount = async () => {};
afterEach(() => unmount());

function Form({ error, disabled, description }: { error?: string; disabled?: boolean; description?: string }) {
    const [name, setName] = useState('');
    return (
        <FormShell onSubmit={() => (name.trim() ? undefined : false)}>
            <RequiredTextField
                label="Name"
                value={name}
                onChange={setName}
                message="Add a name"
                error={error}
                disabled={disabled}
                description={description}
            />
            <button type="submit">Save</button>
        </FormShell>
    );
}

const save = () => act(async () => document.querySelector<HTMLButtonElement>('button')?.click());
const messageUnder = (label: string) => {
    const id = field(label).getAttribute('aria-describedby');
    return id ? document.getElementById(id)?.textContent : undefined;
};

test('a blank name says so only once Save was pressed, and gets the focus', async () => {
    ({ unmount } = await renderInDocument(<Form />));
    expect(field('Name').getAttribute('aria-invalid')).toBeNull();
    expect(messageUnder('Name')).toBeUndefined();

    await save();
    expect(field('Name').getAttribute('aria-invalid')).toBe('true');
    expect(messageUnder('Name')).toBe('Add a name');
    expect(document.activeElement).toBe(field('Name'));

    await type('Name', 'Plans');
    expect(messageUnder('Name')).toBeUndefined();
});

test('a reason from elsewhere shows under the field before Save', async () => {
    ({ unmount } = await renderInDocument(<Form error="A chat with this name exists" />));
    expect(field('Name').getAttribute('aria-invalid')).toBe('true');
    expect(messageUnder('Name')).toBe('A chat with this name exists');
});

test('a field the user may not change asks for nothing', async () => {
    ({ unmount } = await renderInDocument(<Form disabled />));
    await save();
    expect(field('Name').getAttribute('aria-invalid')).toBeNull();
    expect(messageUnder('Name')).toBeUndefined();
});

test('a description shows inside the field', async () => {
    ({ unmount } = await renderInDocument(<Form description="Use your team's name" />));
    expect(
        field('Name').closest('[data-slot="field"]')?.querySelector('[data-slot="field-description"]')?.textContent,
    ).toBe("Use your team's name");
});

test('a plain field keeps password managers out, and a secret that names its autocomplete keeps them in', async () => {
    ({ unmount } = await renderInDocument(
        <FormShell onSubmit={() => {}}>
            <RequiredTextField label="Name" value="" onChange={() => {}} message="Add a name" />
            <RequiredTextField
                label="Client secret"
                type="password"
                autoComplete="new-password"
                value=""
                onChange={() => {}}
                message="Add the client secret"
            />
        </FormShell>,
    ));
    expect(field('Name').getAttribute('autocomplete')).toBe('off');
    for (const ignore of ['data-1p-ignore', 'data-lpignore', 'data-bwignore']) {
        expect(field('Name').hasAttribute(ignore)).toBe(true);
        expect(field('Client secret').hasAttribute(ignore)).toBe(false);
    }
    expect(field('Client secret').getAttribute('autocomplete')).toBe('new-password');
});
