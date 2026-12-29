import { expect, test } from 'bun:test';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { useSpaceHeld } = await import('../../components/vector/hooks/use-space-held');

let held = false;
function Harness() {
    held = useSpaceHeld();
    return null;
}

const send = (target: EventTarget, event: Event) => act(async () => void target.dispatchEvent(event));
const space = (type: string) => new KeyboardEvent(type, { code: 'Space', key: ' ', bubbles: true });

test.each([
    ['is let go', () => send(document.body, space('keyup'))],
    ['is down while the window loses the focus', () => send(window, new Event('blur'))],
])('a held Space ends when it %s', async (_name, end) => {
    await renderInDocument(createElement(Harness));
    await send(document.body, space('keydown'));
    expect(held).toBe(true);
    await end();
    expect(held).toBe(false);
});
