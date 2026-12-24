// A column draws the role its page gives it, such as the main or a list, through that role's class, whose widths
// layout.test.ts pins. A phone's column has a back, a lone chevron named "Back", and a desktop's has none.
import { expect, test } from 'bun:test';
import { installHappyDom } from '../../../happy-dom';
import { renderInDocument } from '../../../render-in-document';

installHappyDom();

const { createElement } = await import('react');
const { LayoutContext } = await import('../../../../components/layout/app/layout-context');
const { Column } = await import('../../../../components/layout/app/column-layout');

type Width = 'flex' | 'sidebar' | 'list' | 'detail' | 'panel';

async function render(width: Width, isMobile = false) {
    const layout = {
        appName: '',
        setAppName: () => {},
        documentTitle: '',
        setDocumentTitle: () => {},
        documentPeople: null,
        setDocumentPeople: () => {},
        sidebarOpen: false,
        setSidebarOpen: () => {},
        sidebarColumnShown: false,
        sidebarMode: 'collapsible' as const,
        sidebarHidden: false,
        setSidebarHidden: () => {},
        isMobile,
        isTablet: false,
    };
    const column = createElement(Column, { id: 'c', width, onBack: () => {}, children: 'Body' });
    const { container, unmount } = await renderInDocument(
        createElement(LayoutContext.Provider, { value: layout }, column),
    );
    const shown = {
        classes: [...(container.firstElementChild?.classList ?? [])].filter((name) => name.startsWith('app-')),
        back: container.querySelector('button[aria-label="Back"]')?.textContent,
    };
    await unmount();
    return shown;
}

test.each([
    ['flex', 'app-main'],
    ['sidebar', 'app-sidebar'],
    ['list', 'app-list'],
    ['detail', 'app-detail'],
    ['panel', 'app-panel'],
] as const)('a %s column carries %s alone', async (width, role) => {
    expect((await render(width)).classes).toEqual([role]);
});

test('on a phone a column has a back named Back, and a desktop has none', async () => {
    expect((await render('detail', true)).back).toBe('');
    expect((await render('detail')).back).toBeUndefined();
});
