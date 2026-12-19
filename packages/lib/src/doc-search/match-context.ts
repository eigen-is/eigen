// The context a find match shows under its text in the command palette: the words around it in its line or block,
// so six hits of one word tell apart. The find controllers, such as the Docs and Drive editors', build it per match.

const CONTEXT_CHARS = 24;

export function matchContext(text: string, start: number, end: number): string {
    const before = start > CONTEXT_CHARS ? '…' : '';
    const after = end + CONTEXT_CHARS < text.length ? '…' : '';
    return (before + text.slice(Math.max(0, start - CONTEXT_CHARS), end + CONTEXT_CHARS) + after).trim();
}
