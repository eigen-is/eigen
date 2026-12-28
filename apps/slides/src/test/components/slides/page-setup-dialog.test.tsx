// Page setup in Slides: the orientation and the size of every slide, a screen shape, a paper or a typed size. A writer
// changes the deck's page with Apply; a viewer reads it.
import { afterEach, expect, mock, test } from 'bun:test';
import type { SlidePage } from '@workspace/lib/vector';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pickOption, pressTrigger } from '@workspace/ui/test/pointer-press';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { act, createElement, useState } = await import('react');
const { PageSetupDialog } = await import('../../../components/slides/page-setup-dialog');

const WIDESCREEN: SlidePage = { slideWidth: 960, slideHeight: 540 };
const STANDARD: SlidePage = { slideWidth: 960, slideHeight: 720 };
const A0 = 'A0 (84.1 cm × 118.9 cm)';

const dialog = () => document.querySelector('[role="dialog"]');
// A footer button, apart from the corner X, which a screen reader calls Close too.
const footerButtons = () => [
    ...(dialog()?.querySelectorAll<HTMLButtonElement>('[data-slot="dialog-footer"] button') ?? []),
];
const button = (label: string) => footerButtons().find((b) => b.textContent === label);
const controls = () => [
    ...(dialog()?.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
        '[role="radio"], [role="combobox"], input:not([aria-hidden])',
    ) ?? []),
];

const click = (element: HTMLElement | undefined) =>
    act(async () => {
        if (!element) throw new Error('nothing to click');
        element.click();
    });

let unmount = async () => {};
afterEach(() => unmount());

const onOpenChange = mock((_open: boolean) => {});
const onPageChange = mock((_page: SlidePage) => {});

const shown = () => field('Slide size').textContent;
const landscape = () => field('Landscape').getAttribute('aria-checked') === 'true';

let setStored = (_page: SlidePage) => {};

// The deck's stored page as live state, so a test can change it the way a peer's write reaches the open dialog.
function Deck({ initial, canWrite }: { initial: SlidePage; canWrite: boolean }) {
    const [open, setOpen] = useState(true);
    const [page, setPage] = useState(initial);
    setStored = setPage;
    return createElement(PageSetupDialog, {
        open,
        onOpenChange: (next: boolean) => {
            onOpenChange(next);
            setOpen(next);
        },
        page,
        canWrite,
        onPageChange,
    });
}

async function render(page: SlidePage = WIDESCREEN, canWrite = true) {
    onOpenChange.mockClear();
    onPageChange.mockClear();
    ({ unmount } = await renderInDocument(createElement(Deck, { initial: page, canWrite })));
}

const peerSets = (page: SlidePage) => act(async () => setStored(page));

// The one page Apply wrote.
async function applied(): Promise<SlidePage> {
    await click(button('Apply'));
    const [[page] = []] = onPageChange.mock.calls;
    if (!page) throw new Error('Apply wrote nothing');
    expect(onPageChange).toHaveBeenCalledTimes(1);
    return page;
}

test('Page setup keeps the dialog contract', async () => {
    await expectFormContract({
        kind: 'dialog',
        render: () => createElement(Deck, { initial: { slideWidth: 500, slideHeight: 300 }, canWrite: true }),
        submitLabel: 'Apply',
        firstField: 'Width',
        onSubmit: onPageChange,
        makeChanged: () => type('Width', '20'),
        makeInvalid: () => type('Height', '1'),
        invalidField: 'Height',
        savesAtOnce: true,
    });
});

test("the sizes are the screen shapes at the deck's long side, the posters, the papers, and Custom", async () => {
    await render();
    expect(dialog()?.querySelector('h2')?.textContent).toBe('Page setup');
    expect(landscape()).toBe(true);
    await pressTrigger(field('Slide size'));
    expect([...document.querySelectorAll('[role="option"]')].map((option) => option.textContent)).toEqual([
        'Widescreen 16:9 (33.9 cm × 19.1 cm)',
        'Standard 4:3 (33.9 cm × 25.4 cm)',
        'Widescreen 16:10 (33.9 cm × 21.2 cm)',
        'A0 (84.1 cm × 118.9 cm)',
        'A1 (59.4 cm × 84.1 cm)',
        'A2 (42.0 cm × 59.4 cm)',
        '18 × 24 in (45.7 cm × 61.0 cm)',
        '24 × 36 in (61.0 cm × 91.4 cm)',
        'Letter (21.6 cm × 27.9 cm)',
        'Tabloid (27.9 cm × 43.2 cm)',
        'Legal (21.6 cm × 35.6 cm)',
        'Statement (14.0 cm × 21.6 cm)',
        'Executive (18.4 cm × 26.7 cm)',
        'Folio (21.6 cm × 33.0 cm)',
        'A3 (29.7 cm × 42.0 cm)',
        'A4 (21.0 cm × 29.7 cm)',
        'A5 (14.8 cm × 21.0 cm)',
        'B4 (25.0 cm × 35.3 cm)',
        'B5 (17.6 cm × 25.0 cm)',
        'Custom',
    ]);
});

test.each([
    ['a 10 in 16:9 deck', 720, 405, 'Widescreen 16:9 (25.4 cm × 14.3 cm)'],
    ['a phone story', 540, 960, 'Widescreen 16:9 (33.9 cm × 19.1 cm)'],
    // PowerPoint files written in cm: 33.867 by 19.05.
    ['a 16:9 deck a hair off', 960.0094488, 540, 'Widescreen 16:9 (33.9 cm × 19.1 cm)'],
    ['an A4 deck turned', 841.8897638, 595.2755906, 'A4 (21.0 cm × 29.7 cm)'],
    ['a 24 by 18 in deck, a paper before a shape', 1728, 1296, '18 × 24 in (45.7 cm × 61.0 cm)'],
    ['a square', 600, 600, 'Custom'],
])('%s shows its name', async (_, slideWidth, slideHeight, name) => {
    await render({ slideWidth, slideHeight });
    expect(shown()).toBe(name);
});

test('a landscape deck switches shape at its own exact width, in one write', async () => {
    await render({ slideWidth: 960.0094488, slideHeight: 540 });
    await pickOption(field('Slide size'), 'Standard 4:3 (33.9 cm × 25.4 cm)');
    const page = await applied();
    expect(page.slideWidth).toBeCloseTo(960.0094488, 9);
    expect(page.slideHeight).toBeCloseTo(720.0070866, 6);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test('a turn swaps the stored sides', async () => {
    await render({ slideWidth: 1000.123456789, slideHeight: 4032 });
    await click(field('Landscape'));
    const page = await applied();
    expect(page.slideWidth).toBeCloseTo(4032, 9);
    expect(page.slideHeight).toBeCloseTo(1000.123456789, 9);
});

test('a typed side is stored in pt, and the other keeps its stored one', async () => {
    await render({ slideWidth: 1000.123456789, slideHeight: 500 });
    await type('Height', '25.4');
    const page = await applied();
    expect(page.slideWidth).toBeCloseTo(1000.123456789, 9);
    expect(page.slideHeight).toBeCloseTo(720, 9);
});

test('a poster picked on a landscape deck is a landscape poster', async () => {
    await render();
    await pickOption(field('Slide size'), A0);
    const page = await applied();
    expect(page.slideWidth).toBeCloseTo((1189 / 25.4) * 72, 9);
    expect(page.slideHeight).toBeCloseTo((841 / 25.4) * 72, 9);
});

test('the largest side can be typed', async () => {
    await render();
    await pickOption(field('Slide size'), 'Custom');
    await type('Width', '142.24');
    expect((await applied()).slideWidth).toBeCloseTo(4032, 9);
});

test('every shape fits the least deck', async () => {
    await render({ slideWidth: 72, slideHeight: 72 });
    await pickOption(field('Slide size'), 'Widescreen 16:9 (4.5 cm × 2.5 cm)');
    expect((await applied()).slideWidth).toBeCloseTo(72, 9);
});

// A side comes back from mm a float off, such as the largest one and an A4 page's.
test.each([
    ['Apply at once', 4032, 2268, async () => {}],
    [
        'a turn and back',
        4032,
        2268,
        async () => {
            await click(field('Portrait'));
            await click(field('Landscape'));
        },
    ],
    [
        'another shape and back',
        4032,
        2268,
        async () => {
            await pickOption(field('Slide size'), A0);
            await pickOption(field('Slide size'), 'Widescreen 16:9 (142.2 cm × 80.0 cm)');
        },
    ],
    [
        'another paper and back',
        (297 / 25.4) * 72,
        (210 / 25.4) * 72,
        async () => {
            await pickOption(field('Slide size'), A0);
            await pickOption(field('Slide size'), 'A4 (21.0 cm × 29.7 cm)');
        },
    ],
])('%s writes nothing', async (_, slideWidth, slideHeight, change) => {
    await render({ slideWidth, slideHeight });
    await change();
    await click(button('Apply'));
    expect(onPageChange).not.toHaveBeenCalled();
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test("a peer's change shows in the open dialog, and Apply then keeps it", async () => {
    await render();
    await peerSets(STANDARD);
    expect(shown()).toBe('Standard 4:3 (33.9 cm × 25.4 cm)');
    await click(button('Apply'));
    expect(onPageChange).not.toHaveBeenCalled();
});

test("a typed page outlives a peer's change, its untouched side too", async () => {
    await render({ slideWidth: 1000.123456789, slideHeight: 500 });
    await type('Height', '25.4');
    await peerSets(WIDESCREEN);
    const page = await applied();
    expect(page.slideWidth).toBeCloseTo(1000.123456789, 9);
    expect(page.slideHeight).toBeCloseTo(720, 9);
});

test('an emptied side counts as a change, so Esc asks before it goes', async () => {
    await render({ slideWidth: 500, slideHeight: 300 });
    await type('Height', '');
    await act(async () => {
        field('Height').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Discard changes?');
});

test('a viewer sees the page read-only, with one Close button', async () => {
    await render({ slideWidth: 500, slideHeight: 300 }, false);
    expect(shown()).toBe('Custom');
    expect(controls().map((control) => control.disabled)).toEqual([true, true, true, true, true]);
    expect(footerButtons().map((b) => b.textContent)).toEqual(['Close']);
    await click(button('Close'));
    expect(onOpenChange.mock.calls).toEqual([[false]]);
    expect(onPageChange).not.toHaveBeenCalled();
});
