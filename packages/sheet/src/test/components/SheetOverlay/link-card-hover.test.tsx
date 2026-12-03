// A mounted Workbook shows a link's card under its cell when the pointer is on the link, and keeps it while the pointer
// travels from the link to the card, even over the gap where the next row's own link lies. Back on the card's cell the
// grid's hover decides again, so a link above takes the card.
import { afterEach, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { stored } from '../../document';

installHappyDom();

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Workbook } = await import('../../../components/Workbook');

const ROW = 40;
const linked = (address: string) => ({ v: address, link: { type: 'webpage' as const, address } });

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

// Links in A1 to A3 on rows ROW tall, in a cell area at the page's origin.
async function mount() {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const data = stored({
        id: 's1',
        name: 'One',
        cells: { A1: linked('https://eigen.is/1'), A2: linked('https://eigen.is/2'), A3: linked('https://eigen.is/3') },
        rows: [[[0, 2], { size: ROW }]],
    });
    await act(async () => root.render(createElement(Workbook, data)));
    cleanup = async () => {
        await act(async () => root.unmount());
        container.remove();
    };
    const grid = container.querySelector('.sheet-cell-table');
    const area = container.querySelector('.sheet-cell-area');
    if (!grid || !area) throw new Error('no grid');
    area.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400);

    // happy-dom lays nothing out, so the anchor and the card get the rects a browser gives them: the card hangs a
    // gap below its cell.
    const layOut = () => {
        const anchor = document.querySelector<HTMLElement>('[data-slot="popover-anchor"]');
        const card = document.querySelector<HTMLElement>('[data-slot="popover-content"]');
        if (!anchor || !card) throw new Error('no card');
        const top = Number.parseFloat(anchor.style.top);
        const height = Number.parseFloat(anchor.style.height);
        anchor.getBoundingClientRect = () => new DOMRect(0, top, Number.parseFloat(anchor.style.width), height);
        card.getBoundingClientRect = () => new DOMRect(0, top + height + 6, 200, 34);
    };
    const moveTo = (x: number, y: number) =>
        act(async () => {
            grid.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: y }));
            grid.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y }));
            await new Promise((resolve) => requestAnimationFrame(resolve));
        });
    // A move the grid's frame never sees, as when a later move in the same frame replaces it.
    const moveUnseen = (x: number, y: number) =>
        act(async () => {
            document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: y }));
        });
    const cardTop = () => document.querySelector<HTMLElement>('[data-slot="popover-anchor"]')?.style.top;
    return { moveTo, moveUnseen, layOut, cardTop };
}

test('the pointer on its way down from the link to its card keeps the card over the next link', async () => {
    const { moveTo, layOut, cardTop } = await mount();
    await moveTo(20, ROW + 20);
    expect(cardTop()).toBe(`${ROW}px`);
    layOut();
    await moveTo(20, ROW + 30);
    await moveTo(20, 2 * ROW + 2);
    expect(cardTop()).toBe(`${ROW}px`);
});

test('back on its own cell after the card, the pointer moving on to another link takes the card there', async () => {
    const { moveTo, layOut, cardTop } = await mount();
    await moveTo(20, ROW + 20);
    layOut();
    await moveTo(20, 2 * ROW + 10);
    await moveTo(20, ROW + 20);
    await moveTo(20, 20);
    expect(cardTop()).toBe('0px');
});

// The anchor's top edge is the card's cell to the hold and the row above to the grid.
test('back from the card over the top edge of its cell, the pointer moving on to the link above takes the card', async () => {
    const { moveTo, layOut, cardTop } = await mount();
    await moveTo(20, ROW + 20);
    layOut();
    await moveTo(20, 2 * ROW + 20);
    await moveTo(20, ROW);
    await moveTo(20, 20);
    expect(cardTop()).toBe('0px');
});

test('back from the card over its cell in a move the grid never sees, the link above takes the card', async () => {
    const { moveTo, moveUnseen, layOut, cardTop } = await mount();
    await moveTo(20, ROW + 20);
    layOut();
    await moveTo(20, 2 * ROW + 20);
    await moveUnseen(20, ROW + 20);
    await moveTo(20, 20);
    expect(cardTop()).toBe('0px');
});

test('a card removed from under the pointer holds nothing, so the link above takes the card', async () => {
    const { moveTo, layOut, cardTop } = await mount();
    await moveTo(20, ROW + 20);
    layOut();
    await moveTo(20, 2 * ROW + 20);
    const remove = document.querySelector('button[aria-label="Remove link"]');
    if (!(remove instanceof HTMLElement)) throw new Error('no Remove link button');
    await act(async () => remove.click());
    await moveTo(20, 20);
    expect(cardTop()).toBe('0px');
});
