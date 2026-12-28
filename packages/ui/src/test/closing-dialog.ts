// Lets a test read a dialog while it fades out. Radix keeps a closing dialog mounted while its exit animation runs, and
// happy-dom never ends one. This adds what the app's stylesheet does to a closed dialog: it fades out, so it stays in
// the document with data-state="closed", unless a class hides it, as on a question. Call what it returns to let go.
export function holdClosingDialogs(): () => void {
    const styles = document.createElement('style');
    styles.textContent = `
[data-slot^="dialog-"][data-state="closed"] { animation-name: fade-out; }
[class~="data-[state=closed]:hidden"][data-state="closed"] { display: none; }
`;
    document.head.append(styles);
    return () => styles.remove();
}

export const closingDialog = () => document.querySelector('[role="dialog"][data-state="closed"]');
