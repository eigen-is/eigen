// The mice of the others on a canvas. The one you follow eases, so a value that is no number is no place for the arrow,
// and the next right one is.

import { afterAll, expect, test } from 'bun:test';
import { NO_FOLLOW, offlinePresence, receivePeers } from '../../awareness-peers';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const { act } = await import('react');
const { CursorLayer } = await import('../../../components/collab');

const provider = offlinePresence();
afterAll(() => provider.destroy());

test('the arrow is gone for a cursor that is no place, and back for the next one that is', async () => {
    let frame = (_dtMs: number) => {};
    const follow = {
        ...NO_FOLLOW,
        watchedId: 1,
        onFrame: (step: typeof frame) => {
            frame = step;
            return () => {};
        },
    };
    const { container } = await renderInDocument(
        <CursorLayer
            provider={provider}
            boxes={new Map()}
            boxToStyle={({ x, y, width, height }) => ({ left: x * 2, top: y * 2, width, height })}
            follow={follow}
        />,
    );
    const arrowAfter = async (cursor: unknown) => {
        await act(async () => {
            receivePeers(provider, { 1: { user: { name: 'Anna', color: '#112233' }, cursor } });
        });
        frame(1_000);
        const { visibility, transform } = container.querySelector<HTMLElement>('.absolute.top-0')?.style ?? {};
        return visibility === 'hidden' ? null : transform;
    };
    expect(await arrowAfter({ x: 10, y: 20 })).toBe('translate(20px, 40px)');
    for (const cursor of [{ x: Number.NaN, y: 20 }, { x: '10', y: 20 }, { x: 10 }]) {
        expect(await arrowAfter(cursor)).toBeNull();
        expect(await arrowAfter({ x: 30, y: 40 })).toBe('translate(60px, 80px)');
    }
});

test('the layer cuts nothing off, since a zoom scales it and the canvas around it clips', async () => {
    const { container } = await renderInDocument(
        <CursorLayer
            provider={provider}
            boxes={new Map()}
            boxToStyle={({ x, y, width, height }) => ({ left: x, top: y, width, height })}
            follow={NO_FOLLOW}
        />,
    );
    await act(async () => {
        receivePeers(provider, { 1: { user: { name: 'Anna', color: '#112233' }, cursor: { x: 5_000, y: 20 } } });
    });
    expect(container.textContent).toBe('Anna');
    expect(container.querySelectorAll('[class*="overflow-"]').length).toBe(0);
});
