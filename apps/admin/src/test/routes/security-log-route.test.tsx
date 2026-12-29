// The Security log page shows one UTC day, newest line first, each row saying what happened and who acted. The filter
// reads the day again for its kind, a row opens its line beside the list with its local and UTC time and the line as
// written, and another filter or day closes it and starts the list at the top. Today, Next day stops at today, and a
// day that is no date opens today; on a phone and for a narrow list the kebab holds Today and the filter. An empty
// day, a failed read, a cut day, lines that could not be read and a log the server can't write each say so, and only
// All's cut day points at the filter.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { DEFAULT_APPEARANCE } from '@workspace/lib/constants/appearance';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference, referenceKind } from '@workspace/lib/types/owner';
import type { SecurityLogDay, SecurityLogKind, SecurityLogLine } from '@workspace/lib/types/security-log';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

// A desktop window, where the list and the detail sit side by side.
const window = installHappyDom();
window.happyDOM.setViewport({ width: 1440, height: 900 });
// happy-dom lays nothing out, so the list's virtualizer would see a scroller 0 px tall and draw no row. Every happy-dom
// window shares one HTMLElement class, so afterAll puts the getter back.
const elementPrototype = window.HTMLElement.prototype;
const clientHeight = Object.getOwnPropertyDescriptor(elementPrototype, 'clientHeight');
Object.defineProperty(elementPrototype, 'clientHeight', { configurable: true, get: () => 900 });

function ref(value: string): Reference {
    const parsed = parseReference(value);
    if (!parsed) throw new Error(`${value} is not a reference`);
    return parsed.ref;
}

const ME = 'u1'.padEnd(32, '0');
const ADA = ref('a'.repeat(32));
const BOB = ref('b'.repeat(32));
const NAMES: Record<string, string> = { [ADA]: 'Ada Admin', [BOB]: 'Bob Member' };
const session = { user: { id: ME, email: 'me@test.eigen.is', name: 'Me' } };
const DAY = '2032-01-02';
const LINES: SecurityLogLine[] = [
    {
        at: new Date('2032-01-02T08:00:00Z'),
        kind: 'sign-in',
        via: 'web',
        method: 'password',
        outcome: 'failed',
        reason: 'INVALID_EMAIL_OR_PASSWORD',
        who: BOB,
        ip: '192.0.2.9',
        browser: 'Firefox',
    },
    { at: new Date('2032-01-02T09:30:00Z'), kind: 'admin', by: ADA, action: 'user.password-reset', target: BOB },
];
const answer = (patch: Partial<SecurityLogDay> = {}) => ({
    lines: LINES,
    skipped: 0,
    matched: LINES.length,
    failingSinceAt: null,
    ...patch,
});

// What the page asked for, and what the next read answers.
const reads: [string, SecurityLogKind | undefined][] = [];
let read: { data?: ReturnType<typeof answer>; error: Error | null } = {
    data: answer(),
    error: null,
};

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realAdmin = { ...(await import('@workspace/lib/admin')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
const realSettings = { ...(await import('@workspace/lib/settings')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => session,
    authClient: { organization: { setActive: async () => {} } },
}));
mock.module('@workspace/lib/admin', () => ({
    ...realAdmin,
    useSetupStatus: () => ({ data: { setupRequired: false }, isLoading: false, error: null }),
    useOrgRole: () => ({ data: 'admin', isLoading: false, error: null, refetch: async () => {} }),
    useIsOrgOwner: () => false,
}));
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePublicConfig: () => ({
        data: { orgId: 'o1', waitlistEnabled: false, appearance: DEFAULT_APPEARANCE },
        isLoading: false,
    }),
    // referenceKind throws on a value that is no reference, as the real hook does.
    usePeople: (refs: readonly Reference[]) =>
        Object.fromEntries(
            refs.map((r) => [r, { displayName: NAMES[r], kind: referenceKind(r), resolvedEmail: '', avatarSrc: '' }]),
        ),
}));
mock.module('@workspace/lib/settings', () => ({
    ...realSettings,
    useSecurityLogDay: (day: string, kind: SecurityLogKind | undefined) => {
        reads.push([day, kind]);
        return read;
    },
    useServerSettings: () => ({ data: { security: { logDays: 30 } } }),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/admin', () => realAdmin);
    mock.module('@workspace/lib/public', () => realPublic);
    mock.module('@workspace/lib/settings', () => realSettings);
    if (clientHeight) Object.defineProperty(elementPrototype, 'clientHeight', clientHeight);
});

const { act, createElement } = await import('react');
const { createMemoryHistory, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { routeTree } = await import('../../routeTree.gen');

const auth = {
    isAuthenticated: true,
    isLoading: false,
    user: { ...session.user, emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
    login: async () => ({ success: true }),
    logout: async () => {},
};

let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => {
    reads.length = 0;
    read = { data: answer(), error: null };
});

async function open(url: string) {
    const history = createMemoryHistory({ initialEntries: [url] });
    const router = createRouter({ routeTree, history, context: { auth } });
    await router.load();
    const rendered = await renderInDocument(createElement(RouterProvider, { router }));
    unmount = rendered.unmount;
    return { search: () => router.state.location.search };
}

const settle = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 20)));
const click = async (element: Element | null | undefined) => {
    if (!element) throw new Error('nothing to click');
    await act(async () => {
        element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
};
const dispatch = async (element: Element | null | undefined, type: 'click' | 'mousedown') => {
    if (!element) throw new Error(`nothing to ${type}`);
    await act(async () => {
        element.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
    });
    await settle();
};
const text = () => document.body.textContent ?? '';
const detailColumn = () => document.querySelector('[data-slot="detail-column"]');
const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const filter = async (label: string) => {
    await click(document.querySelector('[data-slot="select-trigger"]'));
    await click([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === label));
};
const textButton = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label);
const row = (words: string) =>
    [...document.querySelectorAll('[data-index] > button')].find((r) => r.textContent?.includes(words));
const utcToday = () => new Date().toISOString().slice(0, 10);

test('a day shows its lines newest first, each saying what happened and when in UTC, then who acted and from where', async () => {
    await open(`/security-log?day=${DAY}`);
    expect(reads.at(-1)).toEqual([DAY, undefined]);
    const rows = [...document.querySelectorAll('[data-index] > button')].map((r) =>
        [...r.children].map((part) => part.textContent),
    );
    expect(rows[0]).toEqual(['Reset the password of Bob Member09:30', 'Ada Admin']);
    expect(rows[1]).toEqual([
        expect.stringContaining('Sign-in with a password failedFailed'),
        'Bob Member · 192.0.2.9',
    ]);
    expect(text()).toContain('Friday, 2 Jan 2032');
    expect(text()).not.toContain('(UTC)');
});

test('a line whose people are no references still shows', async () => {
    const odd: SecurityLogLine = JSON.parse(
        JSON.stringify({ ...LINES[1], by: 'sync', target: 'not a reference' }),
        (key, value) => (key === 'at' ? new Date(value) : value),
    );
    read = { data: answer({ lines: [odd] }), error: null };
    await open(`/security-log?day=${DAY}`);
    expect(row('Reset the password')?.textContent).toContain('Reset the password of …');
});

test('the filter offers every kind and reads the day again for the one picked', async () => {
    const page = await open(`/security-log?day=${DAY}`);
    await click(document.querySelector('[data-slot="select-trigger"]'));
    expect([...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual([
        'All',
        'Sign-ins',
        'Own changes',
        'Admin',
    ]);
    await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await filter('Admin');
    expect(page.search()).toEqual({ day: DAY, kind: 'admin' });
    expect(reads.at(-1)).toEqual([DAY, 'admin']);
});

test('a row opens its line beside the list with its local and UTC time and the line as written', async () => {
    const page = await open(`/security-log?day=${DAY}`);
    await dispatch(row('Reset the password'), 'click');
    expect(page.search()).toEqual({ day: DAY, line: 1 });
    const detail = detailColumn()?.textContent ?? '';
    expect(detail).toContain('Reset the password of Bob Member');
    expect(detail).toContain('Ada Admin');
    expect(detail).toContain('2 Jan 2032 at 09:30 UTC');
    expect(detail).toContain('"action": "user.password-reset"');
});

test('another filter or another day closes the open line', async () => {
    const page = await open(`/security-log?day=${DAY}&line=1`);
    expect(detailColumn()).not.toBeNull();
    await filter('Sign-ins');
    expect(page.search()).toEqual({ day: DAY, kind: 'sign-in' });
    await unmount();

    const again = await open(`/security-log?day=${DAY}&line=1`);
    await dispatch(button('Previous day'), 'click');
    expect(again.search()).toEqual({ day: '2032-01-01' });
    expect(detailColumn()).toBeNull();
});

test('another filter or another day starts the list at the top, though its lines show at once', async () => {
    await open(`/security-log?day=${DAY}`);
    const scroller = () => row('Reset the password')?.closest('[tabindex="0"]');
    const first = scroller();
    if (!first) throw new Error('no list');
    first.scrollTop = 400;
    await filter('Admin');
    expect(scroller()?.scrollTop).toBe(0);
    const second = scroller();
    if (!second) throw new Error('no list');
    second.scrollTop = 400;
    await dispatch(button('Previous day'), 'click');
    expect(scroller()?.scrollTop).toBe(0);
});

test('Today on a past day shows today and keeps the filter', async () => {
    const page = await open('/security-log?day=2020-02-28&kind=admin');
    await click(textButton('Today'));
    expect(page.search()).toEqual({ day: utcToday(), kind: 'admin' });
    expect(reads.at(-1)).toEqual([utcToday(), 'admin']);
});

test('on a phone the kebab holds Today and the filter, and picking one reads its kind', async () => {
    window.happyDOM.setViewport({ width: 390, height: 844 });
    try {
        const page = await open(`/security-log?day=${DAY}`);
        expect(textButton('Today')).toBeUndefined();
        expect(document.querySelector('[data-slot="select-trigger"]')).toBeNull();
        await click(button('View options'));
        const items = () => [...document.querySelectorAll('[role="menu"] [role^="menuitem"]')];
        expect(items().map((item) => item.textContent)).toEqual(['Today', 'All', 'Sign-ins', 'Own changes', 'Admin']);
        expect(items()[1]?.getAttribute('aria-checked')).toBe('true');
        await click(items().find((item) => item.textContent === 'Sign-ins'));
        expect(page.search()).toEqual({ day: DAY, kind: 'sign-in' });
    } finally {
        window.happyDOM.setViewport({ width: 1440, height: 900 });
    }
});

// Which of the two shows is the list's width, which happy-dom doesn't lay out, so both are in the page.
test('for a narrow list the toolbar has the short day and the same kebab beside the filter', async () => {
    const page = await open(`/security-log?day=${DAY}&line=1`);
    expect(text()).toContain('Fri, 2 Jan 2032');
    expect(document.querySelector('[data-slot="select-trigger"]')).not.toBeNull();
    await click(button('View options'));
    const items = () => [...document.querySelectorAll('[role="menu"] [role^="menuitem"]')];
    expect(items().map((item) => item.textContent)).toEqual(['Today', 'All', 'Sign-ins', 'Own changes', 'Admin']);
    await click(items().find((item) => item.textContent === 'Admin'));
    expect(page.search()).toEqual({ day: DAY, kind: 'admin' });
});

test('Next day on a past day shows the day after', async () => {
    const page = await open('/security-log?day=2020-02-28');
    await dispatch(button('Next day'), 'click');
    expect(page.search()).toEqual({ day: '2020-02-29' });
    expect(reads.at(-1)).toEqual(['2020-02-29', undefined]);
});

test('without a day the page shows today, whose Next day is off', async () => {
    await open('/security-log');
    expect(reads.at(-1)).toEqual([utcToday(), undefined]);
    expect(button('Next day')?.disabled).toBe(true);
    expect(button('Previous day')?.disabled).toBe(false);
});

test('a day that is no date on the calendar shows today', async () => {
    for (const day of ['2032-13-45', '2026-02-30']) {
        await open(`/security-log?day=${day}`);
        expect(reads.at(-1)).toEqual([utcToday(), undefined]);
        await unmount();
    }
});

test('Previous day is off on the oldest day the log keeps', async () => {
    const oldest = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await open(`/security-log?day=${oldest}`);
    expect(button('Previous day')?.disabled).toBe(true);
});

test('an empty day and an empty kind say so', async () => {
    read = { data: answer({ lines: [] }), error: null };
    await open(`/security-log?day=${DAY}`);
    expect(text()).toContain('Nothing was logged on this day.');
    await filter('Own changes');
    expect(text()).toContain('Nothing of this kind was logged on this day.');
});

test('a failed read says why, and not that the line a link names is gone', async () => {
    read = { error: new Error('Server error (500)') };
    await open(`/security-log?day=${DAY}&line=0`);
    expect(text()).toContain('Could not load the security log. Server error (500)');
    expect(text()).not.toContain('Line not found');
    expect(document.querySelectorAll('[aria-label="Loading"]').length).toBe(0);
});

test('a cut day, lines that could not be read and a log the server cannot write are said above the list', async () => {
    read = {
        data: answer({ matched: 12345, skipped: 2, failingSinceAt: new Date('2032-01-02T07:00:00Z') }),
        error: null,
    };
    await open(`/security-log?day=${DAY}`);
    expect(text()).toContain('12,345 lines match on this day, so only the last 2 are shown.');
    expect(text()).toContain('2 lines could not be read and are left out.');
    expect(text()).toContain("Eigen hasn't been able to write to the security log since");
});

test("only All's cut day points at the filter", async () => {
    read = { data: answer({ matched: 12345 }), error: null };
    await open(`/security-log?day=${DAY}`);
    expect(text()).toContain('only the last 2 are shown. A filter narrows them down.');
    await filter('Admin');
    expect(text()).toContain('only the last 2 are shown.');
    expect(text()).not.toContain('A filter narrows them down.');
});
