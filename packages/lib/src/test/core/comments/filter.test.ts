import { describe, expect, test } from 'bun:test';
import { matchesCommentFilter, useCommentFilter } from '../../../core/comments/filter';
import type { CommentEntry } from '../../../types/chat';
import type { CommentCard } from '../../../types/comments';
import type { Reference } from '../../../types/owner';
import { parseReference } from '../../../types/owner';
import { installHappyDom } from '../../happy-dom';

installHappyDom();

function ref(value: string): Reference {
    const parsed = parseReference(value);
    if (!parsed) throw new Error(`${value} is not a reference`);
    return parsed.ref;
}

const ME = ref('me'.padEnd(32, '0'));
const ALICE = ref('alice'.padEnd(32, '0'));
const BOB = ref('bob'.padEnd(32, '0'));

type CommentFilter = Parameters<typeof matchesCommentFilter>[2];

function makeCard(overrides: Partial<CommentCard> = {}): CommentCard {
    return { id: 'c1', title: 't', description: 'd', chatName: 'c1.eigenchat', ...overrides };
}

function makeEntry(overrides: Partial<CommentEntry> = {}): CommentEntry {
    return {
        chatName: 'c1.eigenchat',
        status: 'open',
        resolvedBy: null,
        resolvedAt: null,
        lastAuthor: null,
        lastActivityAt: null,
        messageCount: 0,
        createdAt: new Date(0),
        assignee: null,
        title: null,
        ...overrides,
    };
}

function filter(overrides: Partial<CommentFilter> = {}): CommentFilter {
    return { assignee: 'all', colors: null, status: 'open', ...overrides };
}

describe('matchesCommentFilter — status', () => {
    test('missing entry counts as open', () => {
        expect(matchesCommentFilter(makeCard(), undefined, filter({ status: 'open' }), ME)).toBe(true);
        expect(matchesCommentFilter(makeCard(), undefined, filter({ status: 'resolved' }), ME)).toBe(false);
        expect(matchesCommentFilter(makeCard(), undefined, filter({ status: 'all' }), ME)).toBe(true);
    });

    test('open entry vs each status', () => {
        const entry = makeEntry({ status: 'open' });
        expect(matchesCommentFilter(makeCard(), entry, filter({ status: 'open' }), ME)).toBe(true);
        expect(matchesCommentFilter(makeCard(), entry, filter({ status: 'resolved' }), ME)).toBe(false);
        expect(matchesCommentFilter(makeCard(), entry, filter({ status: 'all' }), ME)).toBe(true);
    });

    test('resolved entry vs each status', () => {
        const entry = makeEntry({ status: 'resolved' });
        expect(matchesCommentFilter(makeCard(), entry, filter({ status: 'open' }), ME)).toBe(false);
        expect(matchesCommentFilter(makeCard(), entry, filter({ status: 'resolved' }), ME)).toBe(true);
        expect(matchesCommentFilter(makeCard(), entry, filter({ status: 'all' }), ME)).toBe(true);
    });
});

describe('matchesCommentFilter — assignee', () => {
    test("'all' matches regardless of assignee", () => {
        expect(matchesCommentFilter(makeCard(), makeEntry({ assignee: ALICE }), filter(), ME)).toBe(true);
        expect(matchesCommentFilter(makeCard(), undefined, filter(), ME)).toBe(true);
    });

    test("'me' matches only the viewer's own reference", () => {
        expect(matchesCommentFilter(makeCard(), makeEntry({ assignee: ME }), filter({ assignee: 'me' }), ME)).toBe(
            true,
        );
        expect(matchesCommentFilter(makeCard(), makeEntry({ assignee: BOB }), filter({ assignee: 'me' }), ME)).toBe(
            false,
        );
        // Missing entry ⇒ assignee null ⇒ never "me", and a visitor with no reference has nothing assigned.
        expect(matchesCommentFilter(makeCard(), undefined, filter({ assignee: 'me' }), ME)).toBe(false);
        expect(
            matchesCommentFilter(makeCard(), makeEntry({ assignee: ME }), filter({ assignee: 'me' }), undefined),
        ).toBe(false);
    });

    // Old Anna is deleted and new Anna gets her address: neither old Anna's id nor the address she was stored by in
    // older data is new Anna's.
    test("'me' leaves out a former holder's assignment, by id or by address", () => {
        const newAnna = ref('newanna'.padEnd(32, '0'));
        for (const assignee of [ref('oldanna'.padEnd(32, '0')), ref('anna@acme.com')]) {
            expect(matchesCommentFilter(makeCard(), makeEntry({ assignee }), filter({ assignee: 'me' }), newAnna)).toBe(
                false,
            );
        }
    });

    test("'unassigned' matches null assignee, including unseeded (missing-entry) cards", () => {
        expect(matchesCommentFilter(makeCard(), undefined, filter({ assignee: 'unassigned' }), ME)).toBe(true);
        expect(
            matchesCommentFilter(makeCard(), makeEntry({ assignee: null }), filter({ assignee: 'unassigned' }), ME),
        ).toBe(true);
        expect(
            matchesCommentFilter(makeCard(), makeEntry({ assignee: ALICE }), filter({ assignee: 'unassigned' }), ME),
        ).toBe(false);
    });

    test('a person compares with the stored reference', () => {
        const entry = makeEntry({ assignee: ALICE });
        expect(matchesCommentFilter(makeCard(), entry, filter({ assignee: { ref: ALICE } }), ME)).toBe(true);
        expect(matchesCommentFilter(makeCard(), entry, filter({ assignee: { ref: BOB } }), ME)).toBe(false);
        expect(matchesCommentFilter(makeCard(), undefined, filter({ assignee: { ref: ALICE } }), ME)).toBe(false);
    });
});

describe('matchesCommentFilter — colors', () => {
    test('null colors matches any card color', () => {
        expect(matchesCommentFilter(makeCard({ color: '#f00' }), undefined, filter(), ME)).toBe(true);
        expect(matchesCommentFilter(makeCard(), undefined, filter(), ME)).toBe(true);
    });

    test("uncolored card matches Set([''])", () => {
        expect(matchesCommentFilter(makeCard(), undefined, filter({ colors: new Set(['']) }), ME)).toBe(true);
        expect(
            matchesCommentFilter(makeCard({ color: '#f00' }), undefined, filter({ colors: new Set(['']) }), ME),
        ).toBe(false);
    });

    test('colored card matches its color', () => {
        expect(
            matchesCommentFilter(makeCard({ color: '#f00' }), undefined, filter({ colors: new Set(['#f00']) }), ME),
        ).toBe(true);
        expect(
            matchesCommentFilter(makeCard({ color: '#0f0' }), undefined, filter({ colors: new Set(['#f00']) }), ME),
        ).toBe(false);
    });
});

describe('matchesCommentFilter — combined', () => {
    test('all facets must pass', () => {
        const card = makeCard({ color: '#f00' });
        const entry = makeEntry({ status: 'open', assignee: ME });
        const f = filter({ status: 'open', assignee: 'me', colors: new Set(['#f00']) });
        expect(matchesCommentFilter(card, entry, f, ME)).toBe(true);
        // One failing facet fails the whole match.
        expect(matchesCommentFilter(card, entry, { ...f, colors: new Set(['#0f0']) }, ME)).toBe(false);
        expect(matchesCommentFilter(card, entry, { ...f, status: 'resolved' }, ME)).toBe(false);
    });
});

describe('useCommentFilter', () => {
    // The hook as a host holds it: `current()` is the latest render, and `change` runs a setter inside act.
    async function mountFilter(defaults?: Partial<CommentFilter>) {
        const { act, createElement } = await import('react');
        const { createRoot } = await import('react-dom/client');
        const renders: ReturnType<typeof useCommentFilter>[] = [];
        function Harness() {
            renders.push(useCommentFilter(defaults));
            return null;
        }
        const root = createRoot(document.createElement('div'));
        await act(async () => root.render(createElement(Harness)));
        const current = () => {
            const latest = renders.at(-1);
            if (!latest) throw new Error('useCommentFilter never rendered');
            return latest;
        };
        return {
            current,
            change: (run: (filter: ReturnType<typeof useCommentFilter>) => void) => act(async () => run(current())),
            unmount: () => act(async () => root.unmount()),
        };
    }

    test('starts on open comments of every assignee and color, and is not active', async () => {
        const { current, unmount } = await mountFilter();
        expect(current().filter).toEqual({ assignee: 'all', colors: null, status: 'open' });
        expect(current().isActive).toBe(false);
        await unmount();
    });

    test("a host's own defaults are not an active filter", async () => {
        const { current, unmount } = await mountFilter({ status: 'all' });
        expect(current().filter.status).toBe('all');
        expect(current().isActive).toBe(false);
        await unmount();
    });

    test('is active after changing status', async () => {
        const { current, change, unmount } = await mountFilter();
        await change((filter) => filter.setStatus('all'));
        expect(current().isActive).toBe(true);
        await unmount();
    });

    test('is active after changing assignee (string and person cases)', async () => {
        const { current, change, unmount } = await mountFilter();
        await change((filter) => filter.setAssignee('me'));
        expect(current().isActive).toBe(true);
        await change((filter) => filter.setAssignee({ ref: ALICE }));
        expect(current().isActive).toBe(true);
        await unmount();
    });

    test('a person filter is equal by the reference it holds, not by object', async () => {
        const { current, change, unmount } = await mountFilter({ assignee: { ref: ALICE } });
        await change((filter) => filter.setAssignee({ ref: ALICE }));
        expect(current().isActive).toBe(false);
        await change((filter) => filter.setAssignee({ ref: BOB }));
        expect(current().isActive).toBe(true);
        await unmount();
    });

    test('is active after changing colors; color equality is by contents', async () => {
        const { current, change, unmount } = await mountFilter({ colors: new Set(['#f00']) });
        await change((filter) => filter.toggleColor('#0f0'));
        expect(current().isActive).toBe(true);
        await change((filter) => filter.toggleColor('#0f0'));
        expect(current().filter.colors).toEqual(new Set(['#f00']));
        expect(current().isActive).toBe(false);
        await change((filter) => filter.toggleColor('#f00'));
        expect(current().filter.colors).toBeNull();
        expect(current().isActive).toBe(true);
        await unmount();
    });

    test('clear goes back to the defaults and reads inactive again', async () => {
        const { current, change, unmount } = await mountFilter({ status: 'all' });
        await change((filter) => filter.setAssignee('me'));
        expect(current().isActive).toBe(true);
        await change((filter) => filter.clear());
        expect(current().filter).toEqual({ assignee: 'all', colors: null, status: 'all' });
        expect(current().isActive).toBe(false);
        await unmount();
    });
});
