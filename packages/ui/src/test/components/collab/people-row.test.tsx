// The top bar shows who else is in the open document. One picture a person whatever their tabs, never your own, the
// name from the account rather than the one a client sends, and the same pictures through a short drop.

import { afterAll, afterEach, beforeEach, describe, expect, jest, mock, test } from 'bun:test';
import type { WebsocketProvider } from 'y-websocket';
import type { PeerState } from '../../awareness-peers';
import { offlinePresence, receivePeers } from '../../awareness-peers';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const accountId = (name: string) => name.padEnd(32, '0');
const MEMBERS = new Map(['anna', 'tom', 'eva', 'max', 'zoe'].map((name) => [accountId(name), `${name} Account`]));

const realAuth = { ...(await import('@workspace/lib/auth')) };
const session = { isAuthenticated: true, isLoading: false, user: { id: accountId('me'), name: 'Me' } };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePerson: (reference: string | undefined) => {
        const displayName = reference && MEMBERS.get(reference);
        return displayName
            ? { kind: 'member', displayName, avatarSrc: `/p/avatar/${reference}` }
            : { kind: 'nobody', displayName: 'Deleted account', avatarSrc: '' };
    },
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/public', () => realPublic);
});

const { act, useMemo, useState } = await import('react');
const { LayoutContext, useLayout } = await import('../../../components/layout/app/layout-context');
const { PeopleRow, useDocumentPeople } = await import('../../../components/collab');
type DocumentPerson = import('../../../components/collab').DocumentPerson;

const state = (name: string, sentName = name): PeerState => ({
    user: { name: sentName, color: '#112233', userId: accountId(name) },
});

let provider: WebsocketProvider;
beforeEach(() => {
    provider = offlinePresence();
    jest.useFakeTimers();
});
afterEach(() => {
    provider.destroy();
    jest.useRealTimers();
});

function Shell({ isMobile, open }: { isMobile: boolean; open: boolean }) {
    const layout = useLayout();
    const [documentPeople, setDocumentPeople] = useState<readonly DocumentPerson[]>([]);
    const value = useMemo(
        () => ({ ...layout, isMobile, documentPeople, setDocumentPeople }),
        [layout, isMobile, documentPeople],
    );
    return (
        <LayoutContext.Provider value={value}>
            <PeopleRow />
            {open && <Editor />}
        </LayoutContext.Provider>
    );
}

function Editor() {
    useDocumentPeople(provider);
    return null;
}

async function openDocument({ isMobile = false } = {}) {
    let close: () => void = () => {};
    function App() {
        const [open, setOpen] = useState(true);
        close = () => setOpen(false);
        return <Shell isMobile={isMobile} open={open} />;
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
    return [...document.querySelectorAll('[role^="menuitem"]')].map((row) => row.textContent ?? '');
}

describe('the pictures in the top bar', () => {
    test('nobody else is nothing at all, also with a second tab of your own', async () => {
        const bar = await openDocument();
        await bar.receive({ 1: state('me') });
        expect(bar.container.innerHTML).toBe('');
    });

    test('a person in two tabs is one picture, and a state without a user nobody', async () => {
        const bar = await openDocument();
        await bar.receive({ 1: state('anna'), 2: state('anna'), 3: {}, 4: { user: { userId: 5 } } });
        expect(bar.pictures()).toBe(1);
        expect(bar.list()).toBeNull();
    });

    test('after three people the rest is a number, whose list names everyone by their account', async () => {
        const bar = await openDocument();
        await bar.receive({ 1: state('anna', 'Someone else'), 2: state('tom'), 3: state('eva') });
        expect(bar.list()).toBeNull();
        await bar.receive({ 4: state('max'), 5: state('zoe') });
        expect(bar.pictures()).toBe(3);
        expect(bar.list()?.textContent).toBe('+2');
        expect(await openList(bar.list())).toEqual([...MEMBERS.values()]);
    });

    test('a phone shows one picture with the count, which opens the list', async () => {
        const bar = await openDocument({ isMobile: true });
        await bar.receive({ 1: state('anna'), 2: state('tom') });
        expect(bar.pictures()).toBe(1);
        expect(bar.list()?.textContent).toBe('2');
        expect(await openList(bar.list())).toEqual(['anna Account', 'tom Account']);
    });

    test('a guest, whom the lookup does not know, has the name they came with', async () => {
        const bar = await openDocument({ isMobile: true });
        await bar.receive({ 1: state('guest', 'Gina Guest') });
        expect(await openList(bar.list())).toEqual(['Gina Guest']);
    });

    test('a short drop moves no picture, and someone who stays away goes', async () => {
        const bar = await openDocument({ isMobile: true });
        await bar.receive({ 1: state('anna'), 2: state('tom') });
        await bar.receive({ 1: null, 2: null });
        await act(async () => void jest.advanceTimersByTime(1_000));
        expect(bar.list()?.textContent).toBe('2');
        await bar.receive({ 2: state('tom') });
        await bar.receive({ 9: state('anna') });
        expect(await openList(bar.list())).toEqual(['anna Account', 'tom Account']);

        await bar.receive({ 9: null });
        await act(async () => void jest.advanceTimersByTime(3_000));
        expect(bar.list()?.textContent).toBe('');
    });

    test('closing the document takes its people out of the bar', async () => {
        const bar = await openDocument();
        await bar.receive({ 1: state('anna') });
        expect(bar.pictures()).toBe(1);
        await bar.close();
        expect(bar.container.innerHTML).toBe('');
    });
});
