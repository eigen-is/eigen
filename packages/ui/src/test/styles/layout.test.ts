// Every width of the app frame is written in layout.css alone, so this pins each role's width on a desktop, a tablet
// and a phone, and that the stylesheet changes a width at the same window width as the hooks that pick the layout.
import { afterEach, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

const window = installHappyDom();

const { createElement } = await import('react');
const { useIsMobile, useIsTablet } = await import('@workspace/lib/media');
const { layoutPx } = await import('../../lib/layout-px');

// happy-dom reads neither comments before a rule, @property nor a cascade layer, so the rules go in without them.
const LAYOUT_CSS = fs
    .readFileSync(path.join(import.meta.dir, '../../styles/layout.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@property[^}]*\}/g, '')
    .replace(/@layer \w+ \{([\s\S]*?)\n\}/g, '$1');

const PHONE = [360, 768];
const TABLET = [769, 1024];
const DESKTOP = [1025, 1440, 1920];

function openWindow(width: number, mediaType: 'screen' | 'print' = 'screen') {
    window.happyDOM.settings.device.mediaType = mediaType;
    window.happyDOM.setViewport({ width, height: 900 });
    document.head.querySelector('style')?.remove();
    const style = document.createElement('style');
    style.textContent = `:root { --border: black; } ${LAYOUT_CSS}`;
    document.head.append(style);
}

afterEach(() => {
    window.happyDOM.settings.device.mediaType = 'screen';
    document.head.querySelector('style')?.remove();
});

function styleOf(className: string) {
    const element = document.createElement('div');
    element.className = className;
    document.body.append(element);
    const { width, maxWidth, flexGrow, flexShrink, borderLeftWidth, paddingTop } = getComputedStyle(element);
    element.remove();
    return { width, maxWidth, flexGrow, flexShrink, borderLeftWidth, paddingTop };
}

test.each([
    ['app-sidebar', '256px', '256px'],
    ['app-list', '320px', '400px'],
    ['app-detail', '320px', '400px'],
])('%s is the screen on a phone, %s on a tablet and %s on a desktop', (role, tablet, desktop) => {
    const widthsAt = (windows: number[]) =>
        windows.map((width) => {
            openWindow(width);
            return styleOf(role).width;
        });
    expect(widthsAt(PHONE)).toEqual(PHONE.map(() => '100%'));
    expect(widthsAt(TABLET)).toEqual(TABLET.map(() => tablet));
    expect(widthsAt(DESKTOP)).toEqual(DESKTOP.map(() => desktop));
});

// Beside a document the panel takes the room the screen has, up to the width of an open thread.
test('a panel grows with the screen', () => {
    const panels = [1024, 1025, 2047, 2048, 2560].map((width) => {
        openWindow(width);
        return [width, styleOf('app-panel').width];
    });
    expect(panels).toEqual([
        [1024, '256px'],
        [1025, '320px'],
        [2047, '320px'],
        [2048, '400px'],
        [2560, '400px'],
    ]);
    openWindow(390);
    expect(styleOf('app-panel').width).toBe('100%');
});

test('a column of a fixed width keeps it beside the main, and grows on a phone', () => {
    openWindow(1440);
    expect(styleOf('app-detail')).toMatchObject({ flexShrink: '0' });
    expect(styleOf('app-main')).toMatchObject({ flexGrow: '1', flexShrink: '1' });
    openWindow(390);
    expect(styleOf('app-detail')).toMatchObject({ flexGrow: '1', flexShrink: '1' });
});

test('the right slot draws its line beside the document, and none on a phone', () => {
    openWindow(769);
    expect(styleOf('app-right-slot').borderLeftWidth).toBe('1px');
    openWindow(768);
    expect(styleOf('app-right-slot').borderLeftWidth).toBe('0px');
});

// A panel's first section, a comment card and a detail's body start at one height under the bar.
test('what is under a bar starts one gutter below it', () => {
    openWindow(1440);
    const tops = ['app-gutter', 'app-section', 'app-detail-body'].map((name) => styleOf(name).paddingTop);
    expect(tops).toEqual(['12px', '12px', '12px']);
});

test('the widths change where the layout does', async () => {
    function Layout() {
        return `${useIsMobile() ? 'phone' : useIsTablet() ? 'tablet' : 'desktop'}`;
    }
    for (const width of [...PHONE, ...TABLET, ...DESKTOP]) {
        openWindow(width);
        const { container, unmount } = await renderInDocument(createElement(Layout));
        const drawn = { '100%': 'phone', '320px': 'tablet', '400px': 'desktop' }[styleOf('app-list').width];
        expect([width, drawn]).toEqual([width, container.textContent ?? undefined]);
        await unmount();
    }
});

// A4 is 794px wide, so a desktop's page would print with its sidebar over the whole sheet.
test('paper narrower than a phone breakpoint keeps the desktop widths', () => {
    openWindow(700, 'print');
    expect(styleOf('app-sidebar').width).toBe('256px');
});

test.each([
    ['app-dialog app-dialog-sm', '448px'],
    ['app-dialog app-dialog-lg', '672px'],
])('%s leaves room beside it on a phone, and is at most %s from 640px up', (classes, widest) => {
    openWindow(639);
    expect(styleOf(classes).maxWidth).toBe('calc(100% - 32px)');
    openWindow(640);
    expect(styleOf(classes).maxWidth).toBe(widest);
});

test('code reads a size as the number the window has now', () => {
    openWindow(1440);
    expect([layoutPx('--app-toolbar-h'), layoutPx('--app-panel-w'), layoutPx('--app-detail-w')]).toEqual([
        48, 320, 400,
    ]);
    openWindow(900);
    expect(layoutPx('--app-detail-w')).toBe(320);
});
