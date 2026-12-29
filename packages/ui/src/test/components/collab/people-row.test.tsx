// The top bar shows who else is in the open document. One picture a person whatever their tabs, never your own, the
// name from the account rather than the one a client sends, and the same pictures through a short drop.

import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from 'bun:test';
import type { WebsocketProvider } from 'y-websocket';
import type { FollowView } from '../../../components/collab';
import type { PeerState } from '../../awareness-peers';
import { offlinePresence, receivePeers } from '../../awareness-peers';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const { DocumentLayout, MEMBERS, mockAccounts, tabOf } = await import('../../document-people');
await mockAccounts();
const { act, useState } = await import('react');
const { useFollow } = await import('../../../components/collab');
const { PeopleRow } = await import('../../../components/collab/people-row');

let provider: WebsocketProvider;
beforeEach(() => {
    provider = offlinePresence();
    jest.useFakeTimers();
});
afterEach(() => {
    provider.destroy();
    jest.useRealTimers();
});

// An editor whose own view plays no part here.
const NO_VIEW: FollowView<null> = {
    read: () => null,
    parse: () => null,
    resolve: () => null,
    current: () => ({ at: {} }),
    show: () => true,
};

function Editor() {
    useFollow(provider, NO_VIEW);
    return null;
}

async function openDocument({ isMobile = false } = {}) {
    let close: () => void = () => {};
    function App() {
        const [open, setOpen] = useState(true);
        close = () => setOpen(false);
        return (
            <DocumentLayout isMobile={isMobile}>
                <PeopleRow />
                {open && <Editor />}
            </DocumentLayout>
        );
    }
    const { container } = await renderInDocument(<App />);
    return {
        container,
        close: () => act(async () => close()),
        receive: (states: Record<number, PeerState | null>) => act(async () => receivePeers(provider, states)),
        pictures: () => [...container.querySelectorAll('[data-slot="avatar"]')].length,
        list: () => container.querySelector('[data-slot="dropdown-menu-trigger"]'),
    };
}

async function openList(trigger: Element | null): Promise<string[]> {
    await act(async () => {
        trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
    });
    return [...document.querySelectorAll('[role="menuitem"] p')].map((name) => name.textContent ?? '');
}

describe('the pictures in the top bar', () => {
    test('nobody else is nothing at all, also with a second tab of your own', async () => {
        const bar = await openDocument();
        await bar.receive({ 1: tabOf('me') });
        expect(bar.container.innerHTML).toBe('');
    });

    test('a person in two tabs is one picture, and a state without a user nobody', async () => {
        const bar = await openDocument();
        await bar.receive({ 1: tabOf('anna'), 2: tabOf('anna'), 3: {}, 4: { user: { userId: 5 } } });
        expect(bar.pictures()).toBe(1);
        expect(bar.list()).toBeNull();
    });

    test('after three people the rest is a number, whose list names everyone by their account', async () => {
        const bar = await openDocument();
        await bar.receive({ 1: tabOf('anna', {}, 'Someone else'), 2: tabOf('tom'), 3: tabOf('eva') });
        expect(bar.list()).toBeNull();
        await bar.receive({ 4: tabOf('max'), 5: tabOf('zoe') });
        expect(bar.pictures()).toBe(3);
        expect(bar.list()?.textContent).toBe('+2');
        expect(await openList(bar.list())).toEqual([...MEMBERS.values()]);
    });

    test('a phone shows one picture with the count, which opens the list', async () => {
        const bar = await openDocument({ isMobile: true });
        await bar.receive({ 1: tabOf('anna'), 2: tabOf('tom') });
        expect(bar.pictures()).toBe(1);
        expect(bar.list()?.textContent).toBe('2');
        expect(await openList(bar.list())).toEqual(['anna Account', 'tom Account']);
    });

    test('a phone shows the person you follow, whoever came first', async () => {
        const frames = spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(0);
        const bar = await openDocument({ isMobile: true });
        // A picture is drawn once its image has a size, which happy-dom never gives it.
        const image = window.HTMLImageElement.prototype;
        const size = Object.getOwnPropertyDescriptor(image, 'naturalWidth') ?? {};
        Object.defineProperty(image, 'naturalWidth', { ...size, get: () => 24 });
        await bar.receive({ 1: tabOf('anna'), 2: tabOf('tom') });
        const shown = () => bar.list()?.querySelector('img')?.alt;
        expect(shown()).toBe('anna Account');
        await openList(bar.list());
        const tom = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].at(1);
        expect(tom?.textContent).toEndWith('Follow');
        await act(async () => tom?.click());
        expect(shown()).toBe('tom Account');
        Object.defineProperty(image, 'naturalWidth', size);
        frames.mockRestore();
    });

    test('a guest, whom the lookup does not know, has the name they came with', async () => {
        const bar = await openDocument({ isMobile: true });
        await bar.receive({ 1: tabOf('guest', {}, 'Gina Guest') });
        expect(await openList(bar.list())).toEqual(['Gina Guest']);
    });

    test('a short drop moves no picture, and someone who stays away goes', async () => {
        const bar = await openDocument({ isMobile: true });
        await bar.receive({ 1: tabOf('anna'), 2: tabOf('tom') });
        await bar.receive({ 1: null, 2: null });
        await act(async () => void jest.advanceTimersByTime(1_000));
        expect(bar.list()?.textContent).toBe('2');
        await bar.receive({ 2: tabOf('tom') });
        await bar.receive({ 9: tabOf('anna') });
        expect(await openList(bar.list())).toEqual(['anna Account', 'tom Account']);

        await bar.receive({ 9: null });
        await act(async () => void jest.advanceTimersByTime(3_000));
        expect(bar.list()?.textContent).toBe('');
    });

    test('closing the document takes its people out of the bar', async () => {
        const bar = await openDocument();
        await bar.receive({ 1: tabOf('anna') });
        expect(bar.pictures()).toBe(1);
        await bar.close();
        expect(bar.container.innerHTML).toBe('');
    });
});
