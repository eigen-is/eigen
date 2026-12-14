// Mail's Keyboard shortcuts list says when the keys are off and links to the setting that turns them on. Esc and Close
// close it.
import { expect, mock, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { MailShortcutsDialog } = await import('../../../components/mail/mail-shortcuts-dialog');

const render = async (enabled: boolean) => {
    const onOpenChange = mock((_open: boolean) => {});
    await renderInDocument(createElement(MailShortcutsDialog, { open: true, onOpenChange, enabled }));
    return onOpenChange;
};

test.each([
    [false, ['Turn them on in Mail settings']],
    [true, []],
])('with the keys on: %s, it links to the setting only while they are off', async (enabled, links) => {
    await render(enabled);
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Older conversation');
    expect([...(dialog?.querySelectorAll('a') ?? [])].map((link) => link.textContent)).toEqual(links);
});

test.each([
    [
        'Esc',
        () =>
            document.activeElement?.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
            ),
    ],
    ['Close', () => document.querySelector<HTMLButtonElement>('[data-slot="dialog-footer"] button')?.click()],
])('%s closes it', async (_way, close) => {
    const onOpenChange = await render(true);
    await act(async () => close());
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});
