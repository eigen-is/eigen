// The button of an app's main action, such as Calendar's Create event, shows its label beside the plus. Condensed, it
// shows the plus alone and still carries the label as its name, for a screen reader.
import { afterEach, expect, test } from 'bun:test';
import { present } from '@workspace/lib/test/present';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { createElement } = await import('react');
const { PrimaryActionButton } = await import('../../components/primary-action-button');

let unmount = async () => {};
afterEach(() => unmount());

async function render(condensed: boolean) {
    ({ unmount } = await renderInDocument(createElement(PrimaryActionButton, { label: 'Create event', condensed })));
    return present(document.querySelector('button'), 'a button');
}

test('the full button shows its label', async () => {
    const button = await render(false);
    expect(button.textContent).toBe('Create event');
});

test('the condensed button shows only the plus and is named by its label', async () => {
    const button = await render(true);
    expect(button.textContent).toBe('');
    expect(button.getAttribute('aria-label')).toBe('Create event');
});
