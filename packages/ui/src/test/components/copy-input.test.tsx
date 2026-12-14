// A copy box's label names its field, so a click on the label focuses it and a screen reader reads it.
import { expect, test } from 'bun:test';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { createElement } = await import('react');
const { CopyInput } = await import('../../components/copy-input');
const { field } = await import('../form-contract');

test('the label names the field', async () => {
    const { container, unmount } = await renderInDocument(
        createElement(CopyInput, { label: 'Server URL', value: 'https://eigen.test/' }),
    );
    expect(field('Server URL') === container.querySelector('input')).toBe(true);
    await unmount();
});
