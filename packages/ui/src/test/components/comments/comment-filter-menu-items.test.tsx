// The comment filter's Color is a set of toggles that keeps the menu open, each named in sentence case, and its Status
// a choice. A row with something on names it after its label.
import { afterEach, expect, mock, test } from 'bun:test';
import { EIGEN_STICKIES_COLORS, softMark } from '@workspace/lib/constants';
import { installHappyDom } from '../../happy-dom';
import { checkRows, clickRow, menuRows, openSubmenu, renderOpenMenu } from '../../menu-rows';

installHappyDom();

const { act, createElement } = await import('react');
const { useCommentFilter } = await import('@workspace/lib/comments');
const { CommentFilterMenuItems } = await import('../../../components/comments/comment-filter-menu-items');

let unmount = async () => {};
afterEach(() => unmount());

const [first, second] = EIGEN_STICKIES_COLORS[0];
const toggleColor = mock((_color: string) => {});
const setStatus = mock((_status: 'open' | 'resolved' | 'all') => {});

async function render() {
    toggleColor.mockClear();
    setStatus.mockClear();
    const filter = {
        filter: { assignee: 'all' as const, colors: new Set([first.value]), status: 'resolved' as const },
        setAssignee: () => {},
        toggleColor,
        setStatus,
        isActive: true,
        clear: () => {},
    };
    ({ unmount } = await renderOpenMenu(createElement(CommentFilterMenuItems, { filter, members: [] })));
}

test('the filter menu holds Assigned to, Color and Status as submenus', async () => {
    await render();
    expect(menuRows()).toEqual(['Assigned to', 'Color1', 'StatusResolved', '—', 'Clear filters']);
});

test('Color checks the colors filtered on and a pick toggles one, the menu staying open', async () => {
    await render();
    await openSubmenu('Color1');
    expect(checkRows().slice(0, 2)).toEqual([
        ['Orange', 'true'],
        ['Yellow', 'false'],
    ]);
    await clickRow('Yellow');
    expect(toggleColor.mock.calls).toEqual([[second.value]]);
    expect(checkRows().length).toBe(EIGEN_STICKIES_COLORS[0].length);
});

test("Color draws each color's dot in the card's mark, so it reads in dark mode too", async () => {
    await render();
    await openSubmenu('Color1');
    const dots = [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"] [style]')];
    expect(dots.map((dot) => dot.style.backgroundColor)).toEqual(
        EIGEN_STICKIES_COLORS[0].map(({ value }) => softMark(value)),
    );
});

test('Status checks the status filtered on and a pick sets it', async () => {
    await render();
    await openSubmenu('StatusResolved');
    expect(checkRows()).toEqual([
        ['Open', 'false'],
        ['Resolved', 'true'],
        ['All', 'false'],
    ]);
    await clickRow('Open');
    expect(setStatus.mock.calls).toEqual([['open']]);
});

test('a row names its choice while it hides something, a starting one too, and Clear filters shows everything', async () => {
    let filter: ReturnType<typeof useCommentFilter> | undefined;
    function Rows() {
        filter = useCommentFilter('open');
        return createElement(CommentFilterMenuItems, { filter, members: [] });
    }
    ({ unmount } = await renderOpenMenu(createElement(Rows)));
    expect(menuRows()).toEqual(['Assigned to', 'Color', 'StatusOpen', '—', 'Clear filters']);

    await act(async () => {
        filter?.setAssignee('unassigned');
        filter?.toggleColor(first.value);
        filter?.toggleColor(second.value);
    });
    expect(menuRows()).toEqual(['Assigned toUnassigned', 'Color2', 'StatusOpen', '—', 'Clear filters']);

    await clickRow('Clear filters');
    expect(menuRows()).toEqual(['Assigned to', 'Color', 'Status']);
});
