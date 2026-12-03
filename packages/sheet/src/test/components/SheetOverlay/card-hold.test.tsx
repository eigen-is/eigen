// While a hover card is held, the link card or the host's comment card, the grid's hover opens no other card, so a cell
// the pointer crosses on its way to one card does not open the other beside it. A close the grid scheduled before the
// comment card held still comes, as the grid hears no moves while the pointer is on that card. A pointer resting on a
// comment closes the link card at once, so the comment card never opens beside it.
import { afterEach, expect, test } from 'bun:test';
import type { CommentHoverTarget } from '@workspace/lib/types/comments';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { stored } from '../../document';

installHappyDom();

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Workbook } = await import('../../../components/Workbook');

const ROW = 40;
// Past the grid's 800 ms pause before a pointer off a link closes its card.
const PAST_CLOSE_PAUSE = 850;

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

// A link in A1 over a comment in A2, on rows ROW tall, in a cell area at the page's origin, with A5 plain.
async function mount() {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const reports: (CommentHoverTarget | null)[] = [];
    const commentCardHeld = { current: false };
    const hooks = {
        onCommentHover: (target: CommentHoverTarget | null) => reports.push(target),
        commentCardHeld,
    };
    const data = stored({
        id: 's1',
        name: 'One',
        cells: { A1: { v: 'link', link: { type: 'webpage' as const, address: 'https://eigen.is' } }, A2: 'b' },
        rows: [[[0, 4], { size: ROW }]],
        records: { comment: { c1: { row: 1, column: 0 } } },
    });
    const commentCards = { c1: { id: 'c1', title: 'One', description: '', chatName: 'c1.eigenchat' } };
    await act(async () => root.render(createElement(Workbook, { ...data, hooks, commentCards })));
    cleanup = async () => {
        await act(async () => root.unmount());
        container.remove();
    };
    const grid = container.querySelector('.sheet-cell-table');
    const area = container.querySelector('.sheet-cell-area');
    if (!grid || !area) throw new Error('no grid');
    area.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400);

    // happy-dom lays nothing out, so the link card hangs a gap below its cell as a browser hangs it.
    const layOut = () => {
        const anchor = document.querySelector<HTMLElement>('[data-slot="popover-anchor"]');
        const card = document.querySelector<HTMLElement>('[data-slot="popover-content"]');
        if (!anchor || !card) throw new Error('no card');
        anchor.getBoundingClientRect = () => new DOMRect(0, 0, 100, ROW);
        card.getBoundingClientRect = () => new DOMRect(0, ROW + 6, 200, 34);
    };
    const moveTo = (x: number, y: number) =>
        act(async () => {
            grid.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: y }));
            grid.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y }));
            await new Promise((resolve) => requestAnimationFrame(resolve));
        });
    const wait = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
    const linkCardShown = () => document.querySelector('[data-slot="popover-content"]') != null;
    return { moveTo, wait, layOut, linkCardShown, commentCardHeld, reports };
}

test('with the comment card held, the pointer over a link opens no link card', async () => {
    const { moveTo, linkCardShown, commentCardHeld } = await mount();
    commentCardHeld.current = true;
    await moveTo(20, 20);
    expect(linkCardShown()).toBe(false);
    commentCardHeld.current = false;
    await moveTo(21, 20);
    expect(linkCardShown()).toBe(true);
});

test('with the comment card held, the pointer off a link schedules no close of the open link card', async () => {
    const { moveTo, wait, linkCardShown, commentCardHeld } = await mount();
    await moveTo(20, 20);
    commentCardHeld.current = true;
    await moveTo(20, 4 * ROW + 20);
    await wait(PAST_CLOSE_PAUSE);
    expect(linkCardShown()).toBe(true);
});

test('a close the grid scheduled still comes while the comment card is held', async () => {
    const { moveTo, wait, linkCardShown, commentCardHeld } = await mount();
    await moveTo(20, 20);
    await moveTo(20, 4 * ROW + 20);
    commentCardHeld.current = true;
    await wait(PAST_CLOSE_PAUSE);
    expect(linkCardShown()).toBe(false);
});

test('with the link card held, the pointer over a comment on its way to the card reports nothing', async () => {
    const { moveTo, layOut, reports } = await mount();
    await moveTo(20, 20);
    layOut();
    await moveTo(20, 30);
    reports.length = 0;
    await moveTo(20, ROW + 5);
    expect(reports).toEqual([]);
    await moveTo(300, ROW + 20);
    await moveTo(20, ROW + 2);
    expect(reports.at(-1)?.cardId).toBe('c1');
});

test('the pointer resting on a comment closes the open link card at once, so its card never opens beside it', async () => {
    const { moveTo, layOut, linkCardShown, reports } = await mount();
    await moveTo(20, 20);
    layOut();
    await moveTo(300, ROW + 20);
    await moveTo(20, ROW + 2);
    expect(reports.at(-1)?.cardId).toBe('c1');
    expect(linkCardShown()).toBe(false);
});
