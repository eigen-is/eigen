// A number that doesn't fit says so as it is typed, and an emptied box, a missing value, only once Save was pressed.
import { afterEach, expect, test } from 'bun:test';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { act, useState } = await import('react');
const { FormShell } = await import('../../components/form-shell');
const { NumberField } = await import('../../components/number-field');
const { field, type } = await import('../form-contract');

let unmount = async () => {};
afterEach(() => unmount());

function Form() {
    const [days, setDays] = useState(30);
    const fits = days >= 1 && days <= 365;
    return (
        <FormShell onSubmit={() => (fits ? undefined : false)}>
            <NumberField label="Days" value={days} onChange={setDays} problem={!fits && 'Use 1 to 365'} />
            <button type="submit">Save</button>
        </FormShell>
    );
}

const message = () => document.querySelector('[data-slot="field-error"]')?.textContent;

test('a number out of range says so at once, and an emptied box once Save was pressed', async () => {
    ({ unmount } = await renderInDocument(<Form />));
    await type('Days', '999');
    expect(message()).toBe('Use 1 to 365');
    await type('Days', '');
    expect(message()).toBeUndefined();
    await act(async () => document.querySelector<HTMLButtonElement>('button')?.click());
    expect(message()).toBe('Use 1 to 365');
    expect(document.activeElement === field('Days')).toBe(true);
});
