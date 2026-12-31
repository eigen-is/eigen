// A key on the list of one of Admin's tables, such as the users or the teams, whose scroller holds the focus. The menu
// that the menu key opens waits for the next frame.
export async function pressListKey(container: HTMLElement, key: string, init: KeyboardEventInit = {}): Promise<void> {
    const { act } = await import('react');
    await act(async () => {
        container
            .querySelector('[tabindex="0"]')
            ?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
        await new Promise((resolve) => requestAnimationFrame(resolve));
    });
}
