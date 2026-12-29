// Whether an input method (IME), which people write Japanese, Chinese or Korean with, is using a key: its Enter
// finishes the word and its arrows choose one. A field that handles Enter itself asks this first, so that Enter doesn't
// also pick a suggestion or save. Safari sends that Enter once the composition has ended, and only keyCode 229 tells.

export function isImeKey(e: KeyboardEvent): boolean {
    return e.isComposing || e.keyCode === 229;
}
