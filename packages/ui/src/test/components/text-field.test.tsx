// A field says nothing while the form is fresh, shows its problem under it once Save was pressed, and shows an error,
// such as a taken name, at once. A description shows inside the field and is read out with it. A field without a
// problem is optional. Password managers stay out of it unless the caller names its autocomplete.
import { afterEach, expect, test } from 'bun:test';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { act, useState } = await import('react');
const { FormShell } = await import('../../components/form-shell');
const { TextField } = await import('../../components/text-field');
const { field, type } = await import('../form-contract');

let unmount = async () => {};
afterEach(() => unmount());

function Form({ error, disabled, description }: { error?: string; disabled?: boolean; description?: string }) {
    const [name, setName] = useState('');
    return (
        <FormShell onSubmit={() => (name.trim() ? undefined : false)}>
            <TextField
                label="Name"
                value={name}
                onChange={setName}
                problem={!name.trim() && 'Add a name'}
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

test('a field without a problem is optional', async () => {
    ({ unmount } = await renderInDocument(
        <FormShell onSubmit={() => false}>
            <TextField label="Nickname" value="" onChange={() => {}} />
            <button type="submit">Save</button>
        </FormShell>,
    ));
    await save();
    expect(field('Nickname').getAttribute('aria-invalid')).toBeNull();
    expect(messageUnder('Nickname')).toBeUndefined();
});

test('a description and a problem are both read out with the field', async () => {
    ({ unmount } = await renderInDocument(<Form description="Use your team's name" />));
    expect(messageUnder('Name')).toBe("Use your team's name");
    await save();
    const ids = field('Name').getAttribute('aria-describedby')?.split(' ') ?? [];
    expect(ids.map((id) => document.getElementById(id)?.textContent)).toEqual(["Use your team's name", 'Add a name']);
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
            <TextField label="Name" value="" onChange={() => {}} />
            <TextField label="Client secret" type="password" autoComplete="new-password" value="" onChange={() => {}} />
        </FormShell>,
    ));
    expect(field('Name').getAttribute('autocomplete')).toBe('off');
    for (const ignore of ['data-1p-ignore', 'data-lpignore', 'data-bwignore']) {
        expect(field('Name').hasAttribute(ignore)).toBe(true);
        expect(field('Client secret').hasAttribute(ignore)).toBe(false);
    }
    expect(field('Client secret').getAttribute('autocomplete')).toBe('new-password');
});

// Sign-in's username drops the mail domain once the value has its own.
test('an end addon that goes while a person types leaves them in the same field', async () => {
    function Username() {
        const [value, setValue] = useState('');
        return (
            <TextField
                label="Username"
                value={value}
                onChange={setValue}
                endAddon={!value.includes('@') && '@eigen.is'}
            />
        );
    }
    ({ unmount } = await renderInDocument(<Username />));
    const input = field('Username');
    input.focus();
    await type('Username', 'jane');
    expect(document.body.textContent).toContain('@eigen.is');
    await type('Username', 'jane@example.com');
    expect(document.body.textContent).not.toContain('@eigen.is');
    // A failing toBe would print the whole React tree.
    expect(document.activeElement === input && field('Username') === input).toBe(true);
});
