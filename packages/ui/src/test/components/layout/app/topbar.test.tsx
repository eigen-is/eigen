// A visitor who is signed out sees a login icon in the top bar, which comes back to the page after the login, and is
// named Enter demo on a demo server. It waits for
// the session check, so a signed-in visitor never sees it flash, and an empty app name gives the bare "eigen" wordmark.
// A signed-out visitor of a public document reads its name in the bar's middle, where a user has the palette.
// A signed-in user's avatar opens the account menu, which a guest gets without the rows only a user has, and which
// names a guest by the session's own name, never by their bare address.

import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { getDemoEnterUrl, getSpaceAppUrl } from '@workspace/lib/api';
import { referenceOf } from '@workspace/lib/types/owner';
import type { ReactNode } from 'react';
import { installHappyDom } from '../../../happy-dom';
import { LAYOUT } from '../../../layout-value';
import { rowLabel } from '../../../menu-rows';
import { renderInDocument } from '../../../render-in-document';

installHappyDom();

type Session = {
    isAuthenticated: boolean;
    isLoading: boolean;
    user: { id: string; name: string; email: string } | null;
};
let session: Session = { isAuthenticated: false, isLoading: false, user: null };
let guest = false;
let demoMode = false;
let serverName = 'eigen';
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => session,
    useIsGuest: () => guest,
    useMyReference: () => (session.user ? referenceOf({ ...session.user, isGuest: guest }) : undefined),
}));
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    useBrandName: () => serverName,
    useDemoMode: () => demoMode,
    useEnabledApps: () => [],
}));
// The bar sits outside a router here, so its links are plain anchors, on a page the router says it is at.
const PAGE = '/drive/fs/alice/default/pub?pid=photo';
const realRouter = { ...(await import('@tanstack/react-router')) };
mock.module('@tanstack/react-router', () => ({
    ...realRouter,
    useRouter: () => ({}),
    useLocation: () => ({ publicHref: PAGE }),
    Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => (
        <a href={to} className={className}>
            {children}
        </a>
    ),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/public', () => realPublic);
    mock.module('@tanstack/react-router', () => realRouter);
});

const { act } = await import('react');
const { LayoutContext } = await import('../../../../components/layout/app/layout-context');
const { Topbar } = await import('../../../../components/layout/app/topbar');

const layout = { ...LAYOUT, appName: 'blog', sidebarMode: 'none' as const };

async function renderBar(appName = 'blog', documentTitle = '', aboutEigen = false): Promise<HTMLElement> {
    const { container } = await renderInDocument(
        <LayoutContext.Provider value={{ ...layout, appName, documentTitle }}>
            <Topbar rootRoute={{ useNavigate: () => () => {} }} aboutEigen={aboutEigen} />
        </LayoutContext.Provider>,
    );
    return container;
}

beforeEach(() => {
    session = { isAuthenticated: false, isLoading: false, user: null };
    guest = false;
    demoMode = false;
    serverName = 'eigen';
});

// The bar's icon link, found by its accessible name.
function loginLink(bar: HTMLElement): HTMLAnchorElement | undefined {
    return [...bar.querySelectorAll('header a')].find(
        (link): link is HTMLAnchorElement =>
            link instanceof HTMLAnchorElement &&
            ['Log in', 'Enter demo'].includes(link.getAttribute('aria-label') ?? ''),
    );
}

describe('the signed-out top bar', () => {
    test('shows a login icon that goes to the login page, with this page as the way back', async () => {
        const link = loginLink(await renderBar());
        expect(link?.getAttribute('aria-label')).toBe('Log in');
        const target = new URL(link?.getAttribute('href') ?? '', window.location.origin);
        expect(target.href.split('?')[0]).toBe(new URL(getSpaceAppUrl('login'), window.location.origin).href);
        expect(target.searchParams.get('redirect')).toBe(`http://localhost:3000${PAGE}`);
    });

    test('shows Enter demo, which goes to the demo entry, on a demo server', async () => {
        demoMode = true;
        const link = loginLink(await renderBar());
        expect(link?.getAttribute('aria-label')).toBe('Enter demo');
        expect(link?.getAttribute('href')).toBe(getDemoEnterUrl());
    });

    test('shows no button while the session is still loading', async () => {
        session = { isAuthenticated: false, isLoading: true, user: null };
        expect(loginLink(await renderBar())).toBeUndefined();
    });

    test('shows no button to a signed-in visitor', async () => {
        session = { isAuthenticated: true, isLoading: false, user: null };
        expect(loginLink(await renderBar())).toBeUndefined();
    });

    test("shows an open document's name, which nothing edits", async () => {
        const bar = await renderBar('docs', 'Holiday plan');
        const title = [...bar.querySelectorAll('header span')].find((span) => span.textContent === 'Holiday plan');
        expect(title).toBeDefined();
        expect(bar.querySelector('header input')).toBeNull();
    });

    test('draws the bare wordmark and titles the page eigen when the app name is empty', async () => {
        const bar = await renderBar('');
        expect(bar.querySelector('header')?.textContent).not.toContain('|');
        expect(document.title).toBe('eigen');
    });
});

// The open account menu's rows as they are on the page, separators uncollapsed, each with its icon.
async function accountMenuRows(bar: HTMLElement): Promise<string[]> {
    const avatar = bar.querySelector('[data-slot="dropdown-menu-trigger"]');
    await act(async () => {
        avatar?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
    });
    return [...(document.querySelector('[role="menu"]')?.children ?? [])].map((row) => {
        if (row.getAttribute('role') === 'separator') return '—';
        const classes = [...(row.querySelector('svg')?.classList ?? [])];
        const icon = classes.find((name) => name.startsWith('lucide-')) ?? 'logo';
        return row.getAttribute('data-slot') === 'dropdown-menu-label' ? 'name' : `${icon} ${rowLabel(row)}`;
    });
}

describe('the account menu', () => {
    beforeEach(() => {
        session = {
            isAuthenticated: true,
            isLoading: false,
            user: { id: 'ada'.padEnd(32, '0'), name: 'Ada', email: 'ada@example.com' },
        };
    });

    test('gives a user the Space pages, the theme, Support, About Eigen and Sign out', async () => {
        expect(await accountMenuRows(await renderBar())).toEqual([
            'name',
            '—',
            'lucide-user-round Profile',
            'lucide-settings Settings',
            'lucide-palette Theme',
            '—',
            'lucide-life-buoy Support',
            'logo About Eigen',
            '—',
            'lucide-log-out Sign out',
        ]);
    });

    test('gives a guest Support, About Eigen and Sign out', async () => {
        guest = true;
        expect(await accountMenuRows(await renderBar())).toEqual([
            'name',
            '—',
            'lucide-life-buoy Support',
            'logo About Eigen',
            '—',
            'lucide-log-out Sign out',
        ]);
    });
});

test("a guest's account menu shows the session's name over their address", async () => {
    session = {
        isAuthenticated: true,
        isLoading: false,
        user: { id: 'guest'.padEnd(32, '0'), name: 'Gina Guest', email: 'gina@outside.org' },
    };
    guest = true;
    // The lookup knows a guest's address as an address only, and the guest has no cards.
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
        Object.assign(
            async (input: URL | RequestInfo, init?: RequestInit) => {
                if (!String(input).endsWith('/users/lookup')) return Response.json([]);
                const { ids }: { ids: string[] } = JSON.parse(String(init?.body ?? '{"ids":[]}'));
                return Response.json(
                    Object.fromEntries(ids.map((id) => [id, { kind: 'email', email: id, memberDomain: false }])),
                );
            },
            { preconnect: fetch.preconnect },
        ),
    );
    await accountMenuRows(await renderBar());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    const label = document.querySelector('[data-slot="dropdown-menu-label"]');
    expect(label?.querySelector('p')?.textContent).toBe('Gina Guest');
    expect(label?.textContent).toContain('gina@outside.org');
    fetchSpy.mockRestore();
});

test("the wordmark and the tab take the server's own name, but say eigen on a page about Eigen", async () => {
    serverName = 'acme';
    const ownWord = (bar: HTMLElement) => bar.querySelector('.eigen-brand .eigen-brand-word');
    expect(ownWord(await renderBar('mail'))).not.toBeNull();
    expect(document.title).toBe('acme|mail⟩');

    const bar = await renderBar('blog', '', true);
    expect(ownWord(bar)).toBeNull();
    expect(bar.textContent).toContain('eigen');
    expect(document.title).toBe('eigen|blog⟩');
});
