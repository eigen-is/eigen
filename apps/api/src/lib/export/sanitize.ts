// The one sanitizer every export and preview body passes, DOMPurify plus a rule of our own: nothing in the result may
// fetch, as a browser opening a download and the drive hero fetch whatever a body references. Resources are data: URIs,
// or the exact preview URLs the caller allows. Beside it are the passes for SVG media, for the text a canvas scene
// holds, such as a text box's or a slide's notes, and for a card's description.

import { isElement, LIGHT_EDITOR_ATTRS, LIGHT_EDITOR_HREF, LIGHT_EDITOR_TAGS } from '@workspace/lib/html';
import { CSS_FETCH_FUNCTIONS, cssStatements, sheetText } from '@workspace/lib/mail/remote-content';
import type { VectorScene } from '@workspace/lib/vector';
import { stripNonXmlChars } from '@workspace/lib/xml';
import DOMPurify from 'isomorphic-dompurify';
import { JSDOM } from 'jsdom';
import type { ExportMedia } from '../document/transform/protocol';
import { toTransferableText } from '../document/transform/protocol';

type SanitizeConfig = Parameters<typeof DOMPurify.sanitize>[1];

// DOMPurify's own config, and the exact URLs other than data: URIs this body keeps. An export embeds every resource as
// a data: URI and passes none. A preview body embeds the media URLs the main thread resolved, so it passes exactly
// those, as exact strings and never as a host or prefix rule.
type SanitizeOptions = SanitizeConfig & { allowedRefs?: ReadonlySet<string> };

// `url(` as the CSS parser reads it, in any case, unless a same-document fragment or a data: URI with no fragment
// follows: Firefox loads a data: SVG named with one (`mask:url(data:…#m)`) as a document and fetches its @import. A
// token, never a url()/quote pair, so no paren or quote inside the URL ends a match early. An unquoted URL ends at
// whitespace, a quote or a paren, a quoted one at its quote. CSS whitespace only: a non-breaking space is part of the
// URL, which then is a relative path.
const CSS_URL =
    /url\((?![\t\n\f\r ]*(?:#|data:[^\t\n\f\r '"()#]*(?:[\t\n\f\r '"()]|$)|'[\t\n\f\r ]*(?:#|data:[^'#]*')|"[\t\n\f\r ]*(?:#|data:[^"#]*")))/gi;
// One of the exact allowed refs as a whole url(), read where CSS_URL matched; none holds a quote, a paren or whitespace.
// The ref is never empty, so no two whitespace runs can trade characters: a long run costs one pass, not its square.
const CSS_ALLOWED_URL = /url\([\t\n\f\r ]*(['"]?)([^'"()\s]+)\1[\t\n\f\r ]*\)/iy;
// What fetches without a url(): the mail rules' function tokens, and attr(), which can read an attribute as a URL.
// WeasyPrint fails the whole export on `attr(name url)`.
const CSS_OTHER_FETCHES = new RegExp(`${CSS_FETCH_FUNCTIONS.source}|attr\\(`, 'i');
const NO_REFS: ReadonlySet<string> = new Set();

// Fetched without a click, on any element DOMPurify keeps: `src` (img, video, audio, source,
// input type=image), `poster`, and the legacy `background`. `srcset` is handled separately.
const REF_ATTRS = ['src', 'poster', 'background'];

// Only the whitespace a URL parser trims: a leading non-breaking space makes a relative path of the rest. A fragment
// makes Firefox load a data: SVG as a document, as in a url().
const isAllowedRef = (value: string, allowed: ReadonlySet<string>): boolean =>
    /^[\t\n\f\r ]*data:[^#]*$/i.test(value) || allowed.has(value);

// The elements whose href points into their own document. On another (an image, feImage) a fragment resolves against
// the document's URL, which is then fetched; SVG 2 gives clipPath and mask no href. Lowercase, as compared.
const FRAGMENT_REF_TAGS = new Set([
    'use',
    'lineargradient',
    'radialgradient',
    'pattern',
    'filter',
    'textpath',
    'mpath',
]);

// A reference into the same document (a gradient, a clip, a <use> glyph) fetches nothing.
const isFragmentRef = (value: string): boolean => /^[\t\n\f\r ]*#\S*[\t\n\f\r ]*$/.test(value);

// Read as a token, never a pair, as remote-content.ts reads a message's CSS: a comment after `url(` is no fragment or
// data: URI, so it fails the lookahead.
function urlFetches(text: string, allowed: ReadonlySet<string>): boolean {
    for (const { index } of text.matchAll(CSS_URL)) {
        CSS_ALLOWED_URL.lastIndex = index;
        const ref = CSS_ALLOWED_URL.exec(text)?.[2];
        if (!ref || !allowed.has(ref)) return true;
    }
    return false;
}

// An escape can hide a fetch in any attribute a CSS parser reads: `fill="\75 rl(…)"` spells `url(`, and
// `url(data:…\23 p)` a fragment. Every fetch needs a function, and no escape spells the `(` that opens one.
const escapesCss = (value: string): boolean => value.includes('\\') && value.includes('(');

const cssFetches = (css: string, allowed: ReadonlySet<string>): boolean =>
    CSS_OTHER_FETCHES.test(css) || urlFetches(css, allowed);

// Every resource an export embeds is a data: URI, and every resource a preview embeds is one of the prepared media
// URLs. So any other CSS url() or fetching attribute came from a peer's edit. A browser opening an HTML download
// fetches those, and a preview body is live DOM in the drive hero, where a fetch would track every viewer. DOMPurify
// keeps url() and src by default, so this restricts them. WeasyPrint's fetcher opens only data: URIs too. An
// <a href> stays, because a browser follows a link only on a click, and sheets and docs hold real links.
function restrictToDataRefs(node: Element, allowed: ReadonlySet<string>): void {
    // SVG presentation attributes (fill, filter, mask, marker-*) are CSS too, so every value is scanned for `url(`.
    for (const { name, value } of [...node.attributes]) {
        if (name === 'style') {
            // A CSS escape spells the same token invisibly to a regex (`\75 rl(…)` is `url(…)` to the parser), so
            // backslashes go before the scan. Generated export CSS never contains one.
            const scanned = value.replace(/\\/g, '');
            if (cssFetches(scanned, allowed)) node.removeAttribute(name);
            else if (scanned !== value) node.setAttribute(name, scanned);
        } else if (urlFetches(value, allowed) || escapesCss(value)) {
            node.removeAttribute(name);
        }
    }
    // A srcset list separates its candidates with the comma a data: URI contains too, so it is dropped and not
    // parsed. No renderer here writes one.
    node.removeAttribute('srcset');
    for (const attr of REF_ATTRS) {
        const value = node.getAttribute(attr);
        if (value != null && !isAllowedRef(value, allowed)) node.removeAttribute(attr);
    }
    // An SVG <image> or <use> refers through href or the older xlink:href. DOMPurify keeps both by default and a
    // browser fetches them, the same tracking as <img src>. jsdom names an SVG <a> in lowercase and an HTML one in
    // uppercase.
    const tag = node.tagName.toLowerCase();
    if (tag === 'a') return;
    const references = FRAGMENT_REF_TAGS.has(tag);
    for (const attr of ['href', 'xlink:href']) {
        const value = node.getAttribute(attr);
        if (value != null && !isAllowedRef(value, allowed) && !(references && isFragmentRef(value))) {
            node.removeAttribute(attr);
        }
    }
}

// DOMPurify's default profile drops every <use>; one that draws a glyph from its own document fetches nothing.
function isSameDocumentUse(node: Element): boolean {
    const refs = [node.getAttribute('href'), node.getAttribute('xlink:href')].filter((ref) => ref !== null);
    return refs.length > 0 && refs.every(isFragmentRef);
}

// Same restriction for CSS text inside <style> elements (the sheets export emits its class rules there). Only the
// statements that fetch go, so the rules beside them survive; a sheet whose kept text still fetches is emptied.
// An element inside an SVG <style> goes too: the sheet is the style's own text, which the element splits.
function restrictStyleTextToDataRefs(node: Element, allowed: ReadonlySet<string>): void {
    const text = sheetText(node);
    // Backslashes go first for the same reason as in style attributes: `@\69 mport` and `\75 rl(` are `@import` and
    // `url(` to a CSS parser but not to the scan.
    const kept = cssStatements(text.replace(/\\/g, ''))
        .filter((statement) => !cssFetches(statement, allowed))
        .join('');
    const stripped = cssFetches(kept, allowed) ? '' : kept;
    if (stripped !== text || node.firstElementChild) node.textContent = stripped;
}

// DOMPurify's MathML profile drops <none>, the empty script slot of an <mmultiscripts> with prescripts. Its namespace
// check still drops one outside a <math>.
export const KEEP_MATHML = { ADD_TAGS: ['none'] };

// Backs the data-only rule up in the browser: the export route sends it as a header, and every HTML
// download carries it as a <meta>.
export const EXPORT_CSP = "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'";

// The sanitizer for every assembled export and preview body, in any app, whether it becomes HTML, a PDF or live DOM.
// It adds the URL restriction to DOMPurify. Its hooks are added and removed around this one synchronous call, so they
// never reach another DOMPurify user.
export function sanitizeExportHtml(html: string, options?: SanitizeOptions): string {
    const { allowedRefs = NO_REFS, ...config } = options ?? {};
    DOMPurify.addHook('afterSanitizeAttributes', (node) => restrictToDataRefs(node, allowedRefs));
    DOMPurify.addHook('uponSanitizeElement', (node, data) => {
        if (data.tagName === 'style' && isElement(node)) restrictStyleTextToDataRefs(node, allowedRefs);
        // Decided per element. DOMPurify's namespace check drops a <use> outside a kept <svg>, whatever the profile.
        if (data.tagName === 'use') data.allowedTags['use'] = isElement(node) && isSameDocumentUse(node);
    });
    try {
        return DOMPurify.sanitize(html, { FORCE_BODY: true, ...config });
    } finally {
        DOMPurify.removeHook('afterSanitizeAttributes');
        DOMPurify.removeHook('uponSanitizeElement');
    }
}

// A <use> draws its target once per reference, so nested ones multiply (6 levels of 10 is a million copies). One stays
// only when every target it names exists and holds no <use>, the one level matplotlib's glyphs need, which also ends
// every cycle. A `%` goes too: a reader may decode it to another id than the one looked up here.
function dropNestedUses(root: Element): void {
    const ids = new Set([...root.querySelectorAll('[id]')].map((el) => el.id));
    const nesting = new Set<string>();
    for (const use of root.querySelectorAll('use')) {
        for (let el: Element | null = use; el; el = el.parentElement) if (el.id) nesting.add(el.id);
    }
    for (const use of root.querySelectorAll('use')) {
        const targets = [use.getAttribute('href'), use.getAttribute('xlink:href')]
            .filter((ref) => ref !== null)
            .map((ref) => ref.trim().slice(1));
        if (targets.some((id) => id.includes('%') || !ids.has(id) || nesting.has(id))) use.remove();
    }
}

// An .svg is read as XML, where DOMPurify's HTML (an unclosed <br>, an &nbsp;) blanks the drawing. Empty with no <svg>.
function toXmlDocument(svg: string): string {
    const dom = new JSDOM(svg, { contentType: 'text/html' });
    const root = dom.window.document.querySelector('svg');
    if (!root) return '';
    dropNestedUses(root);
    // The serializer declares the namespaces itself, and a second xmlns is a duplicate attribute.
    for (const el of root.querySelectorAll('[xmlns]')) el.removeAttribute('xmlns');
    return stripNonXmlChars(new dom.window.XMLSerializer().serializeToString(root));
}

// SVG media is the file's own bytes (an uploaded or pasted drawing) and reaches the transform process as such. A docx
// carries it as a part of its own, and WeasyPrint and librsvg draw its every <use>, so every export arm takes it through
// the data-only pass here, off the event loop, written as XML, which a docx part must be and an .svg data: URI is read
// as. One with no <svg> in it is no drawing, and is dropped like a failed preview.
export function sanitizeExportMedia(media: ExportMedia[]): ExportMedia[] {
    return media.flatMap((item) => {
        if (item.contentType !== 'image/svg+xml') return [item];
        const svg = toXmlDocument(sanitizeExportHtml(Buffer.from(item.data).toString('utf8')));
        return svg ? [{ ...item, data: toTransferableText(svg) }] : [];
    });
}

// The `html` of a text box or a shape is a schemaless collaborator string, and the canvas mounts it through the
// LightEditor sanitizer. So every renderer of it filters to that same set (@workspace/lib/html), and there is one answer
// to what its text can hold. DOMPurify's own profile is far wider. A <table>, an <img src="data:…"> or a <style> a peer
// wrote would be invisible on every live client, yet rendered in the .svg and .html downloads, the PDF and the drive
// hero. A <style> element would also style whatever embeds the box rather than the box itself. The assembled document
// cannot forbid <style> instead, because it carries the generated @font-face block.
const LIGHT_EDITOR_ONLY: SanitizeConfig = {
    ALLOWED_TAGS: LIGHT_EDITOR_TAGS,
    ALLOWED_ATTR: LIGHT_EDITOR_ATTRS,
    // The scheme rule exists for `href`; `target` and `rel` are not URLs, so they have to opt out of it
    // or DOMPurify tests `_blank` against it and drops the new-tab pair the canvas forces onto a link.
    ALLOWED_URI_REGEXP: LIGHT_EDITOR_HREF,
    ADD_URI_SAFE_ATTR: ['target', 'rel'],
};

// A card's description holds the LightEditor's tags and a checklist, the set the board sanitizes it to in the browser.
// A preview takes no click or focus, so a link keeps its text and loses its href.
const CARD_ONLY: SanitizeConfig = {
    ALLOWED_TAGS: [...LIGHT_EDITOR_TAGS, 'label', 'input', 'div'],
    ALLOWED_ATTR: ['type', 'checked', 'inert', 'data-type', 'data-checked'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
};

// A comment card's description, for a preview that draws it. An input is a checklist's box and nothing else, so one a
// peer wrote as a password field or a button comes out as a box too.
export function sanitizeCardHtml(html: string): string {
    DOMPurify.addHook('uponSanitizeElement', (node, { tagName, allowedTags }) => {
        if (tagName === 'input' && isElement(node)) {
            node.setAttribute('type', 'checkbox');
            // Not `disabled`, which would draw the box grey.
            node.setAttribute('inert', '');
        }
        // An <li> inside another with no list between closes the outer one when the preview is parsed again, and the
        // tags after it then close the card around it.
        if (tagName === 'li') allowedTags['li'] = /^(UL|OL)$/.test(node.parentNode?.nodeName ?? '');
    });
    try {
        return sanitizeExportHtml(html, CARD_ONLY);
    } finally {
        DOMPurify.removeHook('uponSanitizeElement');
    }
}

// A canvas scene with each element's `html` body and each slide's notes filtered to the LightEditor's tags and to data:
// refs, so nothing a collaborator wrote in them can fetch anything. Every renderer of an untrusted scene, such as a
// preview or an export, reads the scene through here first and then sanitizes its own assembled output.
export function sanitizeSceneHtml(scene: VectorScene): VectorScene {
    const filtered = (html: string) => sanitizeExportHtml(html, LIGHT_EDITOR_ONLY);
    return {
        ...scene,
        // Most shapes and slides hold no text, and DOMPurify parses even an empty body.
        elements: scene.elements.map((el) =>
            'html' in el && el.html !== '' ? { ...el, html: filtered(el.html) } : el,
        ),
        frames: scene.frames.map((frame) => (frame.notes ? { ...frame, notes: filtered(frame.notes) } : frame)),
    };
}
