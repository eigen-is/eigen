import { describe, expect, mock, spyOn, test } from 'bun:test';
import type { CellLink, CellLinkType } from '@workspace/lib/sheets';
import type { Op } from '@workspace/lib/sheets/ops';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pressEnter } from '@workspace/ui/test/press-enter';
import type { SheetsContext } from '../../state/factories/context';

installHappyDom();

const { act, createElement } = await import('react');
const { toast } = await import('sonner');
const { renderSheetDialog } = await import('../sheet-dialog');
const { LinkEditCard } = await import('../../../components/LinkEditCard');
const { showLinkCard } = await import('../../../state');

const gridMouseDown = mock(() => {});

const SHEETS = [
    { id: 'id_1', name: 'Sheet1', order: 0, config: {}, data: [[null, null]] },
    { id: 'id_2', name: 'Sheet2', order: 1, config: {}, data: [[null, null]] },
];

const linkedSheet = (link: CellLink) => ({ ...SHEETS[0], data: [[{ v: 'go', link }, null]] });

// The link card on A1, inside a stand-in for the grid that listens as cellArea does: editing for Insert link, or the
// hover card of a link already there.
const openCard = async ({
    isEditing = true,
    originType = 'webpage',
    originAddress = '',
    dragging = false,
    held = { type: 'webpage', address: originAddress },
}: {
    isEditing?: boolean;
    originType?: CellLinkType;
    originAddress?: string;
    dragging?: boolean;
    held?: CellLink;
} = {}) => {
    gridMouseDown.mockClear();
    const dialog = await renderSheetDialog(
        () => {},
        {
            // Its own first sheet, as a test may write into the cells.
            sheets: [isEditing ? { ...SHEETS[0], data: [[null, null]] } : linkedSheet(held), SHEETS[1]],
            dragging,
            linkTarget: { sheetId: 'id_1', range: { row: [0, 0], column: [0, 0] } },
            linkCard: isEditing
                ? {
                      sheetId: 'id_1',
                      r: 0,
                      c: 0,
                      rc: '0_0',
                      originText: '',
                      originType,
                      originAddress,
                      position: { left: 0, top: 0, right: 74, bottom: 20 },
                      isEditing,
                  }
                : undefined,
        },
        (context: SheetsContext) =>
            createElement(
                'div',
                { onMouseDown: gridMouseDown },
                context.linkCard && createElement(LinkEditCard, context.linkCard),
            ),
    );
    if (!isEditing) await dialog.setContext((ctx) => showLinkCard(ctx, 0, 0));
    await settle();
    return dialog;
};

// Radix starts listening for outside clicks a tick after a dialog opens, and hands the focus on a moment after one
// unmounts.
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 10)));

const openEditLink = async () => {
    const dialog = await openCard({ isEditing: false, originAddress: 'https://eigen.is' });
    await clickLabelled('Edit link');
    await settle();
    return dialog;
};

const clickLabelled = (label: string) =>
    act(async () => {
        const target = document.querySelector(`button[aria-label="${label}"]`);
        if (!(target instanceof HTMLElement)) throw new Error(`no ${label} button`);
        target.click();
    });

const clickOutside = () =>
    act(async () => {
        const overlay = document.querySelector('[data-slot="dialog-overlay"]');
        overlay?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
        overlay?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        overlay?.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
    });

const pressEscape = () =>
    act(async () => {
        document.activeElement?.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
    });

const link = (context: SheetsContext) => context.sheets[0].data?.[0][0]?.link;

const hoverCard = (dragging = false) => openCard({ isEditing: false, originAddress: 'https://eigen.is', dragging });
const shownCard = () => document.querySelector('button[aria-label="Edit link"]')?.parentElement;

// The anchor spans the cell, so a card with no room below goes above the cell rather than over it, and one in column A
// isn't taken for clipped by the cell area's left edge.
test('the card hangs from its whole cell', async () => {
    await hoverCard();
    const anchor = document.querySelector('.absolute');
    if (!(anchor instanceof HTMLElement)) throw new Error('no anchor');
    expect([anchor.style.left, anchor.style.top, anchor.style.width, anchor.style.height]).toEqual([
        '0px',
        '0px',
        '74px',
        '20px',
    ]);
});

test('the pointer moving on to the next link gets the card a new anchor, which Radix places afresh', async () => {
    const dialog = await hoverCard();
    const first = document.querySelector('.absolute');
    await dialog.setContext((ctx) => {
        const row = ctx.sheets[0].data?.[0];
        if (row) row[1] = { v: 'next', link: { type: 'webpage', address: 'https://eigen.is/next' } };
        if (ctx.linkCard) ctx.linkCard = { ...ctx.linkCard, c: 1, rc: '0_1' };
    });
    expect(document.querySelector('.absolute')).not.toBe(first);
});

test('the card stays away during a drag, or the pointer over it would never reach the document', async () => {
    await hoverCard(true);
    expect(shownCard()).toBeUndefined();
});

test('the card goes when its cell loses the link, such as under a paste', async () => {
    const dialog = await hoverCard();
    expect(shownCard()).not.toBeUndefined();
    await dialog.setContext((ctx) => {
        const cell = ctx.sheets[0].data?.[0][0];
        if (cell) delete cell.link;
    });
    expect(shownCard()).toBeUndefined();
});

// The link the last batch written put on A1.
const saved = (batches: Op[][]) =>
    batches
        .at(-1)
        ?.flatMap((op) =>
            op.kind === 'input'
                ? (op.cells ?? []).map(([, , cell]) => cell?.link)
                : op.kind === 'format' && 'ranges' in op
                  ? [op.set?.link]
                  : [],
        )
        .find(Boolean);

test('Apply saves the link, writes the display text and closes', async () => {
    const dialog = await openCard();
    expect(dialog.dialogs()).toHaveLength(1);
    expect(dialog.title()).toBe('Insert link');
    expect(dialog.footer()).toEqual(['Cancel', 'Apply']);
    expect(dialog.button('Apply')?.dataset.size).toBe('default');
    expect(document.querySelector('[data-slot="dialog-close"]')).not.toBeNull();
    await dialog.type('Display text', 'Eigen');
    await dialog.type('Link address', 'https://eigen.is');
    await dialog.click('Apply');
    const link = { type: 'webpage', address: 'https://eigen.is' } as const;
    expect(dialog.applied().at(-1)).toEqual([
        { kind: 'format', sheet: 'id_1', ranges: [[0, 0, 0, 0]], set: { fc: '#0000ff', un: 1 } },
        { kind: 'input', sheet: 'id_1', cells: [[0, 0, { v: 'Eigen', link }]] },
    ]);
    expect(dialog.context().linkCard).toBeUndefined();
    expect(dialog.dialogs()).toHaveLength(0);
});

test('Enter in the address submits', async () => {
    const dialog = await openCard();
    await dialog.type('Link address', 'https://eigen.is');
    await act(async () => pressEnter(dialog.field('Link address')));
    expect(saved(dialog.applied())).toEqual({ type: 'webpage', address: 'https://eigen.is' });
    expect(dialog.dialogs()).toHaveLength(0);
});

test('Remove link takes the link off its own cell', async () => {
    const dialog = await openCard({ isEditing: false, originAddress: 'https://eigen.is' });
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Remove link"]')?.click());
    expect(dialog.applied()).toEqual([
        [{ kind: 'format', sheet: 'id_1', ranges: [[0, 0, 0, 0]], clear: ['link', 'fc', 'un'] }],
    ]);
    expect(dialog.context().linkCard).toBeUndefined();
});

test('an address Sheets cannot open says why, and Enter keeps it as typed', async () => {
    const dialog = await openCard();
    await dialog.type('Link address', 'javascript:alert(1)');
    const describedBy = dialog.field('Link address').getAttribute('aria-describedby');
    const reason = describedBy ? document.getElementById(describedBy) : null;
    expect(reason?.textContent).toBe('Please enter a valid link');
    expect(reason?.getAttribute('role')).toBe('alert');
    await act(async () => pressEnter(dialog.field('Link address')));
    expect(link(dialog.context())).toBeUndefined();
    expect(dialog.field('Link address').value).toBe('javascript:alert(1)');
    expect(dialog.dialogs()).toHaveLength(1);
});

test('Cancel closes the dialog and leaves the cell as it was', async () => {
    const dialog = await openCard();
    await dialog.type('Link address', 'https://eigen.is');
    await dialog.click('Cancel');
    expect(link(dialog.context())).toBeUndefined();
    expect(dialog.context().linkCard).toBeUndefined();
    expect(dialog.dialogs()).toHaveLength(0);
});

test('a click outside closes the dialog', async () => {
    const dialog = await openCard();
    await clickOutside();
    expect(dialog.dialogs()).toHaveLength(0);
});

// A browser that refuses the clipboard rejects the write, which must reach the error toast, not the console.
test('Copy link writes the address, and a refused clipboard toasts why and rejects nothing unhandled', async () => {
    const writeText = mock(() => Promise.reject(new Error('denied')));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const unhandled = mock(() => {});
    const toastError = spyOn(toast, 'error');
    process.on('unhandledRejection', unhandled);
    try {
        await hoverCard();
        await clickLabelled('Copy link');
        await settle();
        expect(writeText).toHaveBeenCalledWith('https://eigen.is');
        expect(toastError.mock.calls).toEqual([['denied']]);
        expect(unhandled).not.toHaveBeenCalled();
    } finally {
        toastError.mockRestore();
        process.off('unhandledRejection', unhandled);
    }
});

test('the pencil on the hover card opens Edit link on the link as it is', async () => {
    const dialog = await openEditLink();
    expect(dialog.title()).toBe('Edit link');
    expect(dialog.field('Link address').value).toBe('https://eigen.is');
    expect(dialog.context().linkCard).toBeUndefined();
});

test("a link to a range shows its sheet's name, and Apply saves it by the sheet's id", async () => {
    const dialog = await openCard({
        isEditing: false,
        held: { type: 'range', ref: { sheet: 'id_2', rect: [1, 1, 2, 1] } },
    });
    expect(shownCard()?.textContent).toContain('Go to Sheet2!B2:B3');
    await clickLabelled('Edit link');
    await settle();
    expect(dialog.field('Cell range').value).toBe('Sheet2!B2:B3');
    await dialog.type('Cell range', 'C4');
    await dialog.click('Apply');
    expect(saved(dialog.applied())).toEqual({ type: 'range', ref: { sheet: 'id_1', rect: [3, 2, 3, 2] } });
});

test('an open card names its sheet as a peer renames it, and the pencil opens on that name', async () => {
    const dialog = await openCard({
        isEditing: false,
        held: { type: 'range', ref: { sheet: 'id_2', rect: [1, 1, 2, 1] } },
    });
    await dialog.setContext((ctx) => {
        ctx.sheets = [ctx.sheets[0], { ...ctx.sheets[1], name: 'Renamed' }];
    });
    expect(shownCard()?.textContent).toContain('Go to Renamed!B2:B3');
    await clickLabelled('Edit link');
    await settle();
    expect(dialog.field('Cell range').value).toBe('Renamed!B2:B3');
});

test('an open card opens and copies the web page a peer links its cell to', async () => {
    const writeText = mock(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const dialog = await openCard({ isEditing: false, held: { type: 'sheet', sheet: 'id_2' } });
    await dialog.setContext((ctx) => {
        ctx.sheets = [linkedSheet({ type: 'webpage', address: 'https://eigen.is/docs' }), ctx.sheets[1]];
    });
    expect(shownCard()?.textContent).toBe('Open link');
    await clickLabelled('Copy link');
    expect(writeText).toHaveBeenCalledWith('https://eigen.is/docs');
});

// A rendered context is a version the grid may still read, so the pencil writes a new card.
test('the pencil leaves the card of the context before it as it was', async () => {
    const dialog = await openCard({ isEditing: false, originAddress: 'https://eigen.is' });
    const before = dialog.context().linkCard;
    await clickLabelled('Edit link');
    expect(before?.isEditing).toBe(false);
});

test("a mouse press in the dialog doesn't reach the grid", async () => {
    const dialog = await openCard();
    await act(async () => {
        dialog.field('Display text').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(gridMouseDown).not.toHaveBeenCalled();
});

describe('the focus goes back to the grid', () => {
    const closes: [string, (dialog: Awaited<ReturnType<typeof openCard>>) => Promise<unknown>][] = [
        [
            'Apply',
            async (dialog) => {
                await dialog.type('Link address', 'https://eigen.is/docs');
                await dialog.click('Apply');
            },
        ],
        [
            'Enter',
            async (dialog) => {
                await dialog.type('Link address', 'https://eigen.is/docs');
                await act(async () => pressEnter(dialog.field('Link address')));
            },
        ],
        ['Cancel', (dialog) => dialog.click('Cancel')],
        ['Escape', () => pressEscape()],
        [
            'the X',
            () =>
                act(async () => {
                    document.querySelector<HTMLElement>('[data-slot="dialog-close"]')?.click();
                }),
        ],
        ['a click outside', () => clickOutside()],
    ];

    for (const [name, close] of closes) {
        for (const [opened, open] of [
            ['Insert link', () => openCard()],
            ['Edit link', openEditLink],
        ] as const) {
            test(`after ${name} in ${opened}`, async () => {
                const dialog = await open();
                expect(dialog.title()).toBe(opened);
                await close(dialog);
                expect(dialog.dialogs()).toHaveLength(0);
                await settle();
                expect(document.activeElement?.id).toBe('sheet-rich-text-editor');
            });
        }
    }
});

type Picker = Awaited<ReturnType<typeof openCard>>;

describe('the range picker', () => {
    // Edit link on a link to B1, its display text typed, and the grid button pressed.
    const openPicker = async () => {
        const dialog = await openCard({ originType: 'range', originAddress: 'Sheet1!B1' });
        await dialog.type('Display text', 'Totals');
        await clickLabelled('Select cell range');
        expect(dialog.title()).toBe('Select cell range');
        return dialog;
    };

    test('Select brings the dialog back with the picked range and the text as typed', async () => {
        const dialog = await openPicker();
        await dialog.type('Cell range', 'Sheet1!C2');
        await dialog.click('Select');
        expect(dialog.title()).toBe('Edit link');
        expect(dialog.field('Display text').value).toBe('Totals');
        expect(dialog.field('Cell range').value).toBe('Sheet1!C2');
    });

    for (const [how, leave] of [
        ['Cancel', (dialog: Picker) => dialog.click('Cancel')],
        ['Escape', () => pressEscape()],
    ] as const) {
        test(`${how} brings the dialog back with the text as typed`, async () => {
            const dialog = await openPicker();
            await dialog.type('Cell range', 'Sheet1!C2');
            await leave(dialog);
            expect(dialog.title()).toBe('Edit link');
            expect(dialog.field('Display text').value).toBe('Totals');
            expect(dialog.field('Cell range').value).toBe('Sheet1!B1');
        });
    }

    const HOVER_CARD = {
        sheetId: 'id_1',
        r: 0,
        c: 0,
        rc: '0_0',
        originText: '',
        originType: 'webpage' as const,
        originAddress: 'https://eigen.is',
        position: { left: 0, top: 0, right: 74, bottom: 20 },
    };

    test('the link card stays away until a confirm takes its place', async () => {
        const dialog = await openPicker();
        await dialog.setContext((ctx) => {
            const cell = ctx.sheets[0].data?.[0];
            if (cell) cell[0] = { link: { type: 'webpage', address: HOVER_CARD.originAddress } };
            ctx.linkCard = { ...HOVER_CARD, isEditing: false };
        });
        expect(document.querySelector('button[aria-label="Edit link"]')).toBeNull();
        await dialog.show((d) =>
            d.showConfirm({ title: 'Delete sheet?', description: 'A question', onConfirm: () => {} }),
        );
        expect(dialog.dialogs()[0]?.textContent).toContain('A question');
        expect(document.querySelector('button[aria-label="Edit link"]')).not.toBeNull();
    });

    test('Insert link takes its place, as any other dialog does', async () => {
        const dialog = await openPicker();
        await dialog.setContext((ctx) => {
            ctx.linkCard = { ...HOVER_CARD, originAddress: '', isEditing: true };
        });
        expect(dialog.title()).toBe('Insert link');
    });

    test('a pick on another sheet comes back to the link on its own sheet', async () => {
        const dialog = await openPicker();
        await dialog.setContext((ctx) => {
            ctx.currentSheetId = 'id_2';
        });
        await dialog.type('Cell range', 'Sheet2!A1');
        await dialog.click('Select');
        expect(dialog.context().currentSheetId).toBe('id_1');
        await dialog.click('Apply');
        expect(saved(dialog.applied())).toEqual({ type: 'range', ref: { sheet: 'id_2', rect: [0, 0, 0, 0] } });
    });
});
