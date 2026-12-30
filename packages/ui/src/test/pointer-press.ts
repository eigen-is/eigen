// A press on a select's or a bar menu's trigger as a browser handles it and happy-dom doesn't: the press focuses the
// button it lands on unless a handler prevents that, and a finger or a pen then clicks it. Radix opens a select on the
// mouse's press and on any other pointer's click. The plain click, the whole mouse click and the key press that tests
// of a dialog or a page share live here too. Call `installHappyDom()` first.
import { present } from '@workspace/lib/test/present';
import { waitUntil } from '@workspace/lib/test/wait-until';

type PointerType = 'mouse' | 'touch' | 'pen';

// A closed list gives the focus back a task after it left the page, and an open one hears a press outside it a task
// after it opened.
export async function nextTask(): Promise<void> {
    const { act } = await import('react');
    await act(() => new Promise((resolve) => setTimeout(resolve)));
}

export async function pressTrigger(
    trigger: HTMLElement,
    pointerType: PointerType = 'mouse',
    button = 0,
): Promise<void> {
    const { act } = await import('react');
    await act(async () => {
        const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button, pointerType });
        trigger.dispatchEvent(down);
        if (!down.defaultPrevented) trigger.focus();
        if (pointerType !== 'mouse') trigger.click();
    });
    await nextTask();
}

export function selectTrigger(name: string): HTMLElement {
    const trigger = document.querySelector<HTMLElement>(`[role="combobox"][aria-label="${name}"]`);
    if (!trigger) throw new Error(`no select named ${name}`);
    return trigger;
}

export function option(label: string): HTMLElement {
    const found = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (entry) => entry.textContent?.trim() === label,
    );
    if (!found) throw new Error(`no option ${label}`);
    return found;
}

// Opens the select on the trigger and picks an option, both with the pointer, and waits for the focus to settle.
export async function pickOption(
    trigger: HTMLElement,
    label: string,
    pointerType: PointerType = 'mouse',
): Promise<void> {
    const { act } = await import('react');
    await pressTrigger(trigger, pointerType);
    await act(async () => option(label).click());
    await waitUntil(() => !document.querySelector('[role="listbox"]'), 'the list to close');
    await nextTask();
}

// Clicks a control the way code does, without the press before it.
export async function click(target: Element | null | undefined): Promise<void> {
    if (!(target instanceof HTMLElement)) throw new Error('nothing to click');
    const { act } = await import('react');
    await act(async () => target.click());
}

// A whole left click with the mouse: the press, the release and the click, for a control that acts on any of them.
export async function pointerClick(target: Element | null | undefined): Promise<void> {
    const control = present(target, 'something to click');
    const { act } = await import('react');
    await act(async () => {
        control.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        control.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        control.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
}

// A key pressed wherever the focus is.
export async function pressKeyAtFocus(key: string, init: KeyboardEventInit = {}): Promise<void> {
    const { act } = await import('react');
    const target = document.activeElement ?? document.body;
    await act(async () => {
        target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    });
    await nextTask();
}
