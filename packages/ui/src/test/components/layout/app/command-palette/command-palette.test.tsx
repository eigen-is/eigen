// The palette has no Radix trigger, since Mod+K or the search pill opens it. Mod+K works while the user types and on a
// keyboard with other letters. Like every dialog, the palette gives the focus back when it closes, to whatever had it
// when it opened, such as a Drive listing, whose keys then work without a click.
import { afterAll, expect, mock, test } from 'bun:test';
import type { CommandContext } from '@workspace/lib/types/command-palette';
import { drivePath } from '../../../../drive-path';
import { installHappyDom } from '../../../../happy-dom';
import { renderInDocument } from '../../../../render-in-document';

installHappyDom();

// Signed out, so the contacts query stays off.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => ({ user: null }), useIsGuest: () => false }));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { act, createElement, Fragment } = await import('react');
const { detectPlatform } = await import('@tanstack/react-hotkeys');
const { Pencil } = await import('lucide-react');
const { useCommandPalette } = await import('@workspace/lib/command-palette');
const { CommandPaletteProvider } = await import(
    '../../../../../components/layout/app/command-palette/command-palette-provider'
);
const { CommandPalette } = await import('../../../../../components/layout/app/command-palette/command-palette');
const { usePaletteShortcuts } = await import(
    '../../../../../components/layout/app/command-palette/use-palette-shortcuts'
);

const MOD = detectPlatform() === 'mac' ? { metaKey: true } : { ctrlKey: true };

const item = drivePath({ id: 'notes-1', name: 'notes.txt', mimeType: 'text/plain', parentId: 'root' });

// A listing with its selection published, so the empty palette lists the row the listing offers.
async function mountPalette() {
    const ran = { count: 0 };
    const controls = { setOpen: (_open: boolean) => {} };
    const ctx: CommandContext = {
        ownerId: 'owner-1',
        mailOwnerId: null,
        hasMailAccount: false,
        selection: { items: [item] },
        selectionActions: [
            {
                action: { id: 'rename', label: 'Rename', icon: Pencil, group: 'organize' },
                run: () => {
                    ran.count += 1;
                },
            },
        ],
        docSearch: null,
        docSearchSession: null,
        docCommentSearch: null,
        navigate: () => {},
        openDriveCreate: () => {},
        openMailComposeWith: () => {},
        openPreview: () => {},
        toggleTheme: () => {},
    };
    function Host() {
        controls.setOpen = useCommandPalette().setOpen;
        return createElement(
            Fragment,
            null,
            createElement('div', { tabIndex: 0, 'data-list': '' }, 'notes.txt'),
            createElement(CommandPalette, { ctx }),
        );
    }
    const { unmount } = await renderInDocument(createElement(CommandPaletteProvider, null, createElement(Host)));
    const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    const list = document.querySelector<HTMLElement>('[data-list]');
    if (!list) throw new Error('the list did not render');
    list.focus();
    await act(async () => controls.setOpen(true));
    await settle();
    return { list, ran, settle, unmount };
}

// A text field on a page with the palette's shortcut.
async function mountField() {
    function Host() {
        usePaletteShortcuts();
        return createElement('input', { 'data-open': useCommandPalette().open });
    }
    const { container, unmount } = await renderInDocument(
        createElement(CommandPaletteProvider, null, createElement(Host)),
    );
    const input = container.querySelector('input');
    const press = (key: string, shiftKey = false) =>
        act(async () => {
            const init = { ...MOD, key, shiftKey, code: 'KeyK', bubbles: true, cancelable: true };
            input?.dispatchEvent(new KeyboardEvent('keydown', init));
        });
    return { open: () => input?.dataset['open'], press, unmount };
}

// A Russian keyboard types л on the key of the K.
test.each(['k', 'K', 'л'])('Mod+K opens the palette from a text field when the key types %s', async (key) => {
    const { open, press, unmount } = await mountField();
    await press(key);
    expect(open()).toBe('true');
    await press(key);
    expect(open()).toBe('false');
    await unmount();
});

test('Shift+Mod+K does nothing', async () => {
    const { open, press, unmount } = await mountField();
    await press('K', true);
    expect(open()).toBe('false');
    await unmount();
});

test('Escape closes the palette and gives the focus back to the list it opened from', async () => {
    const { settle, unmount } = await mountPalette();
    expect(document.querySelector('[cmdk-input]')).toBe(document.activeElement);
    await act(async () => {
        (document.activeElement ?? document).dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }),
        );
    });
    await settle();
    expect(document.querySelector('[cmdk-input]')).toBeNull();
    expect(document.activeElement?.hasAttribute('data-list')).toBe(true);
    await unmount();
});

test('running a row closes the palette and gives the focus back to the list it opened from', async () => {
    const { ran, settle, unmount } = await mountPalette();
    const row = [...document.querySelectorAll<HTMLElement>('[cmdk-item]')].find((r) =>
        r.textContent?.includes('Rename'),
    );
    if (!row) throw new Error('the row did not render');
    await act(async () => row.click());
    await settle();
    expect(ran.count).toBe(1);
    expect(document.querySelector('[cmdk-input]')).toBeNull();
    expect(document.activeElement?.hasAttribute('data-list')).toBe(true);
    await unmount();
});

// A row that opens a dialog, such as Rename, hands the focus to that dialog. The palette must not pull it to the list
// as it closes: the dialog's focus trap would take it back and select all of the field's text.
test('a row that opens a dialog leaves the focus in it, and the list gets it back when that dialog closes', async () => {
    const { Dialog, DialogContent, DialogTitle } = await import('../../../../../components/dialog');
    const { useState } = await import('react');
    const controls = { setOpen: (_open: boolean) => {} };
    const listFocus = { count: 0 };
    function Host() {
        controls.setOpen = useCommandPalette().setOpen;
        const [renameOpen, setRenameOpen] = useState(false);
        const ctx: CommandContext = {
            ownerId: 'owner-1',
            mailOwnerId: null,
            hasMailAccount: false,
            selection: { items: [item] },
            selectionActions: [
                {
                    action: { id: 'rename', label: 'Rename', icon: Pencil, group: 'organize' },
                    run: () => setRenameOpen(true),
                },
            ],
            docSearch: null,
            docSearchSession: null,
            docCommentSearch: null,
            navigate: () => {},
            openDriveCreate: () => {},
            openMailComposeWith: () => {},
            openPreview: () => {},
            toggleTheme: () => {},
        };
        return createElement(
            Fragment,
            null,
            createElement('div', { tabIndex: 0, 'data-list': '', onFocus: () => listFocus.count++ }, 'notes.txt'),
            createElement(CommandPalette, { ctx }),
            createElement(
                Dialog,
                { open: renameOpen, onOpenChange: setRenameOpen },
                createElement(
                    DialogContent,
                    { 'aria-describedby': undefined },
                    createElement(DialogTitle, null, 'Rename'),
                    // The caret goes to the end of the name, so a trap that took the focus back would show as a
                    // selection of the whole name.
                    createElement('input', {
                        defaultValue: 'notes.txt',
                        autoFocus: true,
                        ref: (input: HTMLInputElement | null) => input?.setSelectionRange(9, 9),
                    }),
                ),
            ),
        );
    }
    const { unmount } = await renderInDocument(createElement(CommandPaletteProvider, null, createElement(Host)));
    const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    document.querySelector<HTMLElement>('[data-list]')?.focus();
    listFocus.count = 0;
    await act(async () => controls.setOpen(true));
    await settle();
    const row = [...document.querySelectorAll<HTMLElement>('[cmdk-item]')].find((r) =>
        r.textContent?.includes('Rename'),
    );
    await act(async () => row?.click());
    await settle();
    expect(document.querySelector('[cmdk-input]')).toBeNull();
    const input = document.querySelector('input');
    expect(document.activeElement === input).toBe(true);
    expect(listFocus.count).toBe(0);
    expect([input?.selectionStart, input?.selectionEnd]).toEqual([9, 9]);

    await act(async () => {
        input?.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }),
        );
    });
    await settle();
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    expect(document.activeElement?.hasAttribute('data-list')).toBe(true);
    await unmount();
});
