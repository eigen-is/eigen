// The tab strip reads the book: a tab per sheet in tab order, named and colored as the book holds it, a hidden sheet's
// tab hidden, and All sheets listing the shown sheets with their colors.

import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { renderSheetDialog } = await import('../sheet-dialog');
const { SheetTab } = await import('../../../components/SheetTab');
const { workbookOf } = await import('../../book');
const { bookParams } = await import('./book-params');

const openTabs = () =>
    renderSheetDialog(
        () => {},
        {
            ...bookParams(
                workbookOf(
                    { name: 'First', fields: { color: '#ff0000' } },
                    { name: 'Gone', fields: { hide: 1 } },
                    { name: 'Last' },
                ),
            ),
            allowEdit: true,
        },
        () => createElement(SheetTab),
    );

const tabs = () => [...document.querySelectorAll<HTMLElement>('[role="button"]')];

test('a tab per sheet in tab order, with its name, its color and a hidden one hidden', async () => {
    await openTabs();
    expect(tabs().map((tab) => tab.textContent)).toEqual(['First', 'Gone', 'Last']);
    expect(tabs().map((tab) => tab.classList.contains('hidden'))).toEqual([false, true, false]);
    expect(tabs()[0].querySelector<HTMLElement>('[aria-hidden="true"][style]')?.style.backgroundColor).toBe('#ff0000');
    expect(tabs()[2].querySelector('[style]')).toBeNull();
    expect(tabs()[0].getAttribute('aria-current')).toBe('true');
});

test('All sheets lists the shown sheets, each with its color', async () => {
    await openTabs();
    const all = document.querySelector<HTMLElement>('button[aria-label="All sheets"]');
    await act(async () => {
        all?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    const rows = [...document.querySelectorAll('[role="menuitemradio"]')];
    expect(rows.map((row) => row.textContent)).toEqual(['First', 'Last']);
    expect(rows[0].querySelector<HTMLElement>('[style]')?.style.backgroundColor).toBe('#ff0000');
});
