// HTML as strings, for browser and server code alike: escaping, plain text to paragraphs and back, and the tags and
// attributes a LightEditor body keeps, which the canvas and the API's exports filter to, and how many items of a
// task list are checked. A node guard such as isElement reads only the node, so it lives here too; the helpers
// that need a `document` live in html-dom.

export function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

// Plain text → paragraph HTML, the inverse of stripTagsServer: one <p> per line, escaped. The one
// builder for "this text becomes a rich-text body" (the canvas' text paste, the demo builder).
export function textToParagraphHtml(text: string): string {
    return text
        .split('\n')
        .map((line) => `<p>${escapeHtml(line)}</p>`)
        .join('');
}

// A light editor writes a blank line as an empty paragraph, which a mail client draws with no height at all.
export function showBlankLines(html: string): string {
    return html.replaceAll('<p></p>', '<p><br></p>');
}

// Browser code uses `htmlToPlainText` from ./html-dom; this regex variant is for Node and Bun, where there is no
// `document`.
export function stripTagsServer(html: string): string {
    if (!html) return '';
    const text = dropUnshown(html)
        .replace(/<\/(p|div|li|h[1-6]|blockquote|tr)>/gi, '\n\n')
        .replace(/<br(?=[\s/>])[^<>]*>/gi, '\n')
        // `[^<>]`, not `[^>]`: a `<` no `>` follows would rescan the rest of the input from every `<`.
        .replace(/<[a-z/!?][^<>]*>/gi, '');
    // The inverse of escapeHtml, plus `&nbsp;`. `&amp;` decodes last, so an escaped `&amp;lt;` comes back as the
    // literal `&lt;` and not as a `<`.
    return text
        .replace(/&nbsp;/gi, ' ')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

// Dropped whole, content included: the parser reads their content as raw text up to the first matching
// end tag, and it is code or a fallback no page shows. ./html-dom's DROP_TAGS starts from these.
export const RAW_TEXT_DROP_TAGS = ['script', 'style', 'noscript', 'iframe', 'title'] as const;
const UNSHOWN_START = new RegExp(`<(?:!--|(${RAW_TEXT_DROP_TAGS.join('|')})(?=[\\t\\n\\f\\r />]))`, 'gi');
const RAW_TEXT_END: Record<string, RegExp> = Object.fromEntries(
    RAW_TEXT_DROP_TAGS.map((tag) => [tag, new RegExp(`</${tag}(?=[\\t\\n\\f\\r />])`, 'gi')]),
);
const COMMENT_END = /--!?(?=>)/g;

// One forward pass, since a comment can hold a `<style>` and a style a `<!--`: an element or a comment left open
// swallows the rest, as it does in the parser.
function dropUnshown(html: string): string {
    let kept = '';
    let from = 0;
    UNSHOWN_START.lastIndex = 0;
    for (let start = UNSHOWN_START.exec(html); start; start = UNSHOWN_START.exec(html)) {
        kept += html.slice(from, start.index);
        const tag = start[1]?.toLowerCase();
        const end = tag ? RAW_TEXT_END[tag] : COMMENT_END;
        // `<!-->` is a whole comment, so its end may share the dashes of its start.
        end.lastIndex = start.index + 2;
        // The `>` is looked for once, after the first end tag: in the pattern, every end tag would look for it.
        const gt = end.test(html) ? html.indexOf('>', end.lastIndex) : -1;
        if (gt < 0) return kept;
        from = UNSHOWN_START.lastIndex = gt + 1;
    }
    return kept + html.slice(from);
}

// The canvas sanitizer in ./html-dom and the API's exports filter to this one list; two lists would print a `<table>`
// or data: `<img>` a peer wrote that is invisible live. A card's description adds the checklist on top, in
// sanitizeCommentCardHtml in the browser and sanitizeCardHtml in the API.
export const LIGHT_EDITOR_BLOCK_TAGS = ['p', 'blockquote', 'ul', 'ol', 'li'] as const;
export const LIGHT_EDITOR_MARK_TAGS = ['strong', 'em', 'u', 's'] as const;
export const LIGHT_EDITOR_TAGS: string[] = [...LIGHT_EDITOR_BLOCK_TAGS, ...LIGHT_EDITOR_MARK_TAGS, 'a', 'br'];
export const LIGHT_EDITOR_ATTRS = ['href', 'target', 'rel'];

// A javascript:, data: or vbscript: href is an XSS vector, and this HTML is rendered through dangerouslySetInnerHTML.
export const LIGHT_EDITOR_HREF = /^(https?:|mailto:)/i;

// TipTap's TaskItem writes `data-checked="true|false"` on every task-list <li>, nested lists included.
// `[^<>]`, not `[^>]`: a run of `<li` in an attribute's value would rescan the rest of the input from every one.
const TASK_ITEM = /<li[^<>]*\bdata-checked="(?:true|false)"/g;
const CHECKED_TASK_ITEM = /<li[^<>]*\bdata-checked="true"/g;

// How far a task list is done, such as a card's checklist: its progress bar and the moment it completes.
export function countTaskItems(html: string): { checked: number; total: number } {
    return { checked: html.match(CHECKED_TASK_ITEM)?.length ?? 0, total: html.match(TASK_ITEM)?.length ?? 0 };
}

// A DOM walk meets text and comments too; the element nodes are the ones with tags and attributes.
export function isElement(node: Node): node is Element {
    return node.nodeType === 1;
}
