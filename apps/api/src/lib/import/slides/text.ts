// The text of one element, such as a text box or the shape it sits in, from the runs a deck's reader finds in the file:
// its HTML, and the one typography the element draws it in, which is that of most of its characters. A reader opens
// each paragraph and hands over its runs in order.

import { escapeHtml } from '@workspace/lib/html';
import type { Textual } from '@workspace/lib/vector';
import { DEFAULT_TEXT_BOX_PROPS, MAX_HTML_BYTES, snapSlideFontSize } from '@workspace/lib/vector';

// A single line's spacing in an office file, as a CSS line height.
export const SINGLE_LINE_HEIGHT = DEFAULT_TEXT_BOX_PROPS.lineHeight;

export type ListTag = 'ul' | 'ol';
type Marks = { bold: boolean; italic: boolean; underline: boolean; strike: boolean };

// Its sizes in the frame's px.
export type RunStyle = Marks & { fontFamily: string; size: number; color: string; letterSpacing: number };

// Escaped text, or a <br> (no style: it takes its neighbors' marks).
type Run = { html: string; style?: RunStyle; href?: string };
type TextParagraph = { list: ListTag | undefined; level: number; runs: Run[]; text: boolean };

export type BodyText = Pick<
    Textual,
    'html' | 'fontFamily' | 'fontSize' | 'fontWeight' | 'fontStyle' | 'textDecoration' | 'color' | 'letterSpacing'
>;

export type TextBody = {
    paragraph(list: ListTag | undefined, level: number): void;
    run(text: string, style: RunStyle, href: string | undefined): void;
    lineBreak(): void;
    // Undefined when the runs show no text. `mixed` when they differ in what an element has one of: a run in another
    // size, color, font or letter spacing loses its own. A caller that keeps only the HTML, such as the speaker notes',
    // asks for every mark in it.
    read(slideWidth: number, marksInHtml: boolean): (BodyText & { mixed: boolean }) | undefined;
};

export function textBody(): TextBody {
    // Characters per run style, so the element takes the style most of its text is in.
    const covered = new Map<string, RunStyle & { chars: number }>();
    const paragraphs: TextParagraph[] = [];
    // The runs' HTML so far in UTF-16 units, each at least a byte: past the cap the canvas keeps, it is cut anyway.
    let html = 0;
    return {
        paragraph: (list, level) => {
            paragraphs.push({ list, level, runs: [], text: false });
        },
        run: (text, style, href) => {
            const paragraph = paragraphs[paragraphs.length - 1];
            const key = JSON.stringify(style);
            const entry = covered.get(key) ?? { ...style, chars: 0 };
            entry.chars += text.replace(/\s/g, '').length;
            covered.set(key, entry);
            paragraph.text ||= text.length > 0;
            if (html > MAX_HTML_BYTES) return;
            const escaped = escapeHtml(text.slice(0, MAX_HTML_BYTES + 1 - html));
            html += escaped.length;
            paragraph.runs.push({ html: escaped, style, href });
        },
        lineBreak: () => {
            if (html > MAX_HTML_BYTES) return;
            paragraphs[paragraphs.length - 1].runs.push({ html: '<br>' });
            html += 4;
        },
        read: (slideWidth, marksInHtml) => {
            const counted = [...covered.values()].filter((style) => style.chars > 0);
            const [main] = counted.sort((a, b) => b.chars - a.chars);
            if (!main) return undefined;
            // A mark is the element's only when every character has it: the editor can't take one off a run.
            const every = (mark: keyof Marks) => !marksInHtml && counted.every((style) => style[mark]);
            const marks: Marks = {
                bold: every('bold'),
                italic: every('italic'),
                underline: every('underline'),
                strike: every('strike'),
            };
            return {
                html: htmlOf(paragraphs, marks),
                fontFamily: main.fontFamily,
                // Snapped: a 44 pt title shows 44 pt, not 44.000000001.
                fontSize: snapSlideFontSize(main.size, slideWidth),
                fontWeight: marks.bold ? 'bold' : 'normal',
                fontStyle: marks.italic ? 'italic' : 'normal',
                textDecoration: marks.underline ? 'underline' : marks.strike ? 'line-through' : 'none',
                color: main.color,
                letterSpacing: main.letterSpacing,
                mixed: counted.some(
                    (style) =>
                        style.size !== main.size ||
                        style.color !== main.color ||
                        style.fontFamily !== main.fontFamily ||
                        style.letterSpacing !== main.letterSpacing,
                ),
            };
        },
    };
}

// Speaker notes without the empty lines they end in. A paragraph of only spaces or breaks shows as one too.
export function withoutEndLines(html: string): string {
    let end = html.length;
    while (html.endsWith('</p>', end)) {
        const start = html.lastIndexOf('<p>', end - 1);
        if (
            html
                .slice(start, end)
                .replace(/<[^>]*>/g, '')
                .trim()
        )
            break;
        end = start;
    }
    return html.slice(0, end);
}

type OpenList = { tag: ListTag; level: number };

// A paragraph's HTML token by token: an entity, a tag or one character.
const HTML_TOKEN = /&[^;]*;|<[^>]*>|./gsu;

function htmlPrefix(html: string, bytes: number): string {
    let prefix = '';
    let used = 0;
    for (const [token] of html.matchAll(HTML_TOKEN)) {
        used += Buffer.byteLength(token);
        if (used > bytes) break;
        prefix += token;
    }
    return prefix;
}

// Bulleted paragraphs nest as lists by level, each list inside the item before it. Cut at a paragraph so the canvas
// reader keeps it whole, and every list still closed.
function htmlOf(paragraphs: TextParagraph[], marks: Marks): string {
    const closing = (open: OpenList[]) =>
        open
            .map((list) => `</li></${list.tag}>`)
            .reverse()
            .join('');
    let html = '';
    let bytes = 0;
    let open: OpenList[] = [];
    for (const paragraph of paragraphs) {
        const next = [...open];
        let piece = '';
        const { list, level } = paragraph;
        if (!list || !paragraph.text) {
            piece = closing(next.splice(0));
        } else {
            while ((next.at(-1)?.level ?? -1) > level) piece += closing(next.splice(-1));
            if (next.at(-1)?.level === level && next.at(-1)?.tag !== list) piece += closing(next.splice(-1));
            if (next.at(-1)?.level === level) {
                piece += '</li><li>';
            } else {
                piece += `<${list}><li>`;
                next.push({ tag: list, level });
            }
        }
        const inline = inlineOf(paragraph.runs, marks);
        const size = Buffer.byteLength(`${piece}<p>${inline}</p>`);
        const room = MAX_HTML_BYTES - bytes - Buffer.byteLength(closing(next));
        if (size > room) {
            // A first paragraph too long to fit keeps its start, cut between tokens.
            if (!html)
                return `${piece}<p>${htmlPrefix(inline, room - (size - Buffer.byteLength(inline)))}</p>${closing(next)}`;
            break;
        }
        piece += `<p>${inline}</p>`;
        html += piece;
        bytes += size;
        open = next;
    }
    return html + closing(open);
}

// A run's marks the box lacks, neighbors with the same marks sharing their tags.
function inlineOf(runs: Run[], box: Marks): string {
    const decoration = box.underline ? 'underline' : box.strike ? 'strike' : undefined;
    let html = '';
    let current = '';
    let close = '';
    for (const run of runs) {
        if (run.style) {
            const { style, href } = run;
            const tags = [
                style.bold && !box.bold && 'strong',
                style.italic && !box.italic && 'em',
                style.underline && decoration !== 'underline' && 'u',
                style.strike && decoration !== 'strike' && 's',
            ].filter((tag) => tag !== false);
            const open = (href ? `<a href="${escapeHtml(href)}">` : '') + tags.map((tag) => `<${tag}>`).join('');
            if (open !== current) {
                html += close + open;
                current = open;
                close =
                    tags
                        .map((tag) => `</${tag}>`)
                        .reverse()
                        .join('') + (href ? '</a>' : '');
            }
        }
        html += run.html;
    }
    return html + close;
}
