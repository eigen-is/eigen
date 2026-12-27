// The find bar tells its host when it opens or closes, once per change, even when the host hands in a new callback
// on every render, as the comments column does. Its keys open and close it from anywhere on the page.
import { afterEach, expect, test } from 'bun:test';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const { detectPlatform, HotkeysProvider } = await import('@tanstack/react-hotkeys');
const { act, createElement, useState } = await import('react');
const { DocSearchProvider, useOptionalDocSearchBar } = await import('../../../components/search/doc-search-provider');

let unmount = async () => {};
afterEach(() => unmount());

const controller = { search: () => [], highlightAll: () => {}, reveal: () => {} };

test('a host with a new callback each render hears each open change once', async () => {
    const calls: boolean[] = [];
    let rerender = () => {};
    let openBar = () => {};
    function Grab() {
        const bar = useOptionalDocSearchBar();
        if (bar) openBar = bar.open;
        return null;
    }
    function Host() {
        const [, setTick] = useState(0);
        rerender = () => setTick((t) => t + 1);
        return createElement(DocSearchProvider, {
            controller,
            onOpenChange: (open: boolean) => {
                calls.push(open);
            },
            children: createElement(Grab),
        });
    }
    ({ unmount } = await renderInDocument(createElement(Host)));
    await act(async () => openBar());
    for (let i = 0; i < 3; i++) await act(async () => rerender());
    expect(calls).toEqual([false, true]);
});

// ⌘H hides the app on a Mac, so only Ctrl+H elsewhere opens the bar.
test.each<['mac' | 'windows', string, boolean, boolean]>([
    ['mac', 'f', false, true],
    ['mac', 'h', true, true],
    ['mac', 'h', false, false],
    ['windows', 'f', false, true],
    ['windows', 'h', true, true],
    ['windows', 'h', false, true],
])('on %s, Mod with %s (Shift %p) opens the bar: %p, and Escape closes it', async (platform, key, shiftKey, opens) => {
    const isMac = platform === 'mac';
    const bound = createElement(DocSearchProvider, { controller, children: null });
    const defaultOptions = { hotkey: { platform } };
    ({ unmount } = await renderInDocument(createElement(HotkeysProvider, { defaultOptions, children: bound })));
    const press = async (init: KeyboardEventInit) => {
        const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
        await act(async () => document.body.dispatchEvent(event));
        return event;
    };
    const bar = () => document.querySelector('input');
    const pressed = await press({ key, shiftKey, metaKey: isMac, ctrlKey: !isMac });
    expect(bar() !== null).toBe(opens);
    expect(pressed.defaultPrevented).toBe(opens);
    await press({ key: 'Escape' });
    expect(bar()).toBeNull();
});

test("undo and redo in the bar run the document's history, on a Russian layout too", async () => {
    const ran: string[] = [];
    const host = createElement(DocSearchProvider, {
        controller,
        onUndo: () => ran.push('undo'),
        onRedo: () => ran.push('redo'),
        children: null,
    });
    ({ unmount } = await renderInDocument(host));
    const MOD = detectPlatform() === 'mac' ? { metaKey: true } : { ctrlKey: true };
    const press = async (init: KeyboardEventInit) => {
        const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...MOD, ...init });
        await act(async () => (document.querySelector('input') ?? document.body).dispatchEvent(event));
        return event.defaultPrevented;
    };
    await press({ key: 'f' });
    expect(await press({ key: 'z', code: 'KeyZ' })).toBe(true);
    expect(await press({ key: 'я', code: 'KeyZ' })).toBe(true);
    expect(await press({ key: 'н', code: 'KeyY' })).toBe(true);
    expect(await press({ key: 'x', code: 'KeyX' })).toBe(false);
    expect(ran).toEqual(['undo', 'undo', 'redo']);
});
