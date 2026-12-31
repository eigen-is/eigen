// The texts of an element a screen reader reads, in order and one per piece of text, so a test sees a word that has no
// place on the screen and misses one that is hidden from a screen reader.
export function readAloud(element: Element): string[] {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const texts: string[] = [];
    while (walker.nextNode()) {
        const { parentElement, textContent } = walker.currentNode;
        if (textContent && !parentElement?.closest('[aria-hidden="true"]')) texts.push(textContent);
    }
    return texts;
}
