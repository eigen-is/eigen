// A select's label names it and its hint describes it, so a click on the label focuses it and a screen reader reads
// both, as with a text field.
import { expect, test } from 'bun:test';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { SelectField } = await import('../../components/select-field');

test('the label names the select, and the hint is read out with it', async () => {
    const { unmount } = await renderInDocument(
        <SelectField
            label="Theme"
            description="System follows your computer."
            value="dark"
            onChange={() => {}}
            options={[{ value: 'dark', label: 'Dark' }]}
        />,
    );
    const select = document.getElementById(document.querySelector('label')?.htmlFor ?? '');
    expect(select?.getAttribute('role')).toBe('combobox');
    expect(select?.textContent).toBe('Dark');
    expect(document.getElementById(select?.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
        'System follows your computer.',
    );
    await unmount();
});
