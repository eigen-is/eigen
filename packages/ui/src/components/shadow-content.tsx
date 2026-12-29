// ShadowContent draws what someone else wrote, such as a mail message, inside a closed shadow root, so the sender's CSS
// can't reach the app and the app's can't reach the message. It scales a too-wide layout down to fit, makes bare
// addresses links, opens links in a new tab and highlights a search term. Every caller, such as the mail reading pane,
// passes HTML the API sanitized, so scripts are the server's concern. The HTML text is never rewritten here, only the
// parsed tree.

import { buildSearchRegex } from '@workspace/lib/doc-search';
import { findLinks, findWebLinks } from '@workspace/lib/validation';
import type React from 'react';
import { useEffect, useRef } from 'react';
import { cn } from '../lib/utils';

type ShadowContentProps = {
    content: string;
    className?: string;
    // HTML gets a light canvas: a formatted mail is written for a light background but rarely sets one, so its own dark
    // text would be unreadable on a dark one. Plain text has no colors of its own and follows the app theme.
    contentType: 'html' | 'text';
    // The term a ?q= link lands with. The highlight lives here because the shadow root is closed.
    highlightTerm?: string;
};

export function ShadowContent({
    content,
    className,
    contentType,
    highlightTerm,
    ...props
}: ShadowContentProps & React.HTMLAttributes<HTMLDivElement>) {
    const shadowHostRef = useRef<HTMLDivElement>(null);
    const shadowRootRef = useRef<ShadowRoot | null>(null);

    useEffect(() => {
        const hostElement = shadowHostRef.current;
        if (!hostElement) return;

        if (contentType === 'html') {
            hostElement.style.colorScheme = 'light';
            return;
        }

        const syncTheme = () => {
            const isDark = document.documentElement.classList.contains('dark');
            hostElement.style.colorScheme = isDark ? 'dark' : 'light';
        };

        syncTheme();

        const observer = new MutationObserver(syncTheme);
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
        return () => observer.disconnect();
    }, [contentType]);

    useEffect(() => {
        const hostElement = shadowHostRef.current;
        if (!hostElement) return;

        if (shadowRootRef.current) {
            shadowRootRef.current.innerHTML = '';
        } else {
            shadowRootRef.current = hostElement.attachShadow({ mode: 'closed', clonable: true });
        }

        const shadowRoot = shadowRootRef.current;

        const contentContainer = document.createElement('div');
        contentContainer.className = 'shadow-content-container';

        if (contentType === 'html') {
            contentContainer.innerHTML = content;
            linkAddresses(contentContainer, findWebLinks);
        } else {
            contentContainer.textContent = content;
            contentContainer.style.whiteSpace = 'pre-wrap';
            linkAddresses(contentContainer, findLinks);
        }
        openLinksInNewTab(contentContainer);
        // Marked before the content is attached: once it is, Firefox lays a long mail out again for each mark.
        const firstMark = highlightTerm ? highlightMatches(contentContainer, highlightTerm) : undefined;

        const styleElement = document.createElement('style');
        styleElement.textContent = `
      .shadow-content-container {
        font-family: var(--font-sans);
        color: light-dark(#333, #e8eaed);
        line-height: 1.5;
        /* fit-content gives the content's natural width, which the scale-to-fit below reads. A mail
           with a fixed-width layout is wider than the host, and text that wraps is as wide as the host.
           overflow-wrap keeps one long word, such as a URL, from widening that measurement. */
        width: fit-content;
        min-width: 100%;
        box-sizing: border-box;
        overflow-wrap: anywhere;
        ${contentType === 'html' ? 'background: #fff; padding: var(--shadow-card-padding, 0px); border-radius: var(--shadow-card-radius, 0px);' : ''}
      }
      a { color: #2563eb; text-decoration: none; }
      a:hover { text-decoration: underline; }
      ${contentType === 'html' ? 'a.bare-address { color: inherit; text-decoration: underline; }' : ''}
      img { max-width: 100%; height: auto; }
      mark.search-highlight { background-color: #fde047; color: #1f2937; border-radius: 2px; }

      p, ul, ol, blockquote { margin-bottom: 1em; }
      /* The composer's quote. One the sender styled keeps that look, since some mail indents with a blockquote. */
      blockquote:where(:not([style])) {
        margin: 1em 0;
        padding-left: 1em;
        border-left: 3px solid #d1d5db;
        color: #6b7280;
        font-style: italic;
      }
      h1, h2, h3, h4, h5, h6 { margin-top: 1.5em; margin-bottom: 0.5em; font-weight: var(--font-weight-medium); }
    `;

        shadowRoot.appendChild(styleElement);
        shadowRoot.appendChild(contentContainer);

        // This runs only now, because a style element parses no sheet until it is in a tree.
        for (const style of contentContainer.querySelectorAll('style')) {
            if (style.sheet) dropDarkRules(style.sheet);
        }

        // The offset* sizes ignore the transform, so the observer never triggers itself. The negative margin takes
        // back the height the scale removed.
        const fitToHost = () => {
            // All reads before all writes: an offset* read after a style write forces a layout flush.
            const hostWidth = hostElement.offsetWidth;
            const hostHeight = hostElement.offsetHeight;
            if (hostWidth === 0) return;
            const scale = Math.min(1, hostWidth / contentContainer.offsetWidth);
            if (scale < 1) {
                hostElement.style.transform = `scale(${scale})`;
                hostElement.style.transformOrigin = 'top left';
                hostElement.style.marginBottom = `${-(1 - scale) * hostHeight}px`;
            } else {
                hostElement.style.transform = '';
                hostElement.style.marginBottom = '';
            }
        };
        // Fit before the scroll, so scrollIntoView sees the scaled layout.
        fitToHost();
        firstMark?.scrollIntoView({ block: 'center' });

        const resizeObserver = new ResizeObserver(fitToHost);
        resizeObserver.observe(hostElement);
        resizeObserver.observe(contentContainer);
        return () => resizeObserver.disconnect();
    }, [content, contentType, highlightTerm]);

    return <div ref={shadowHostRef} className={cn('shadow-host', className)} {...props} />;
}

const DARK_CONDITION = /prefers-color-scheme\s*:\s*dark/i;

// A prefers-color-scheme query reads the OS setting, not the canvas the mail draws on. The rules go through the CSSOM,
// because cutting a span out of the sanitized text can join its neighbors into a token the server refused.
function dropDarkRules(parent: CSSStyleSheet | CSSGroupingRule) {
    for (let i = parent.cssRules.length - 1; i >= 0; i--) {
        const rule = parent.cssRules[i];
        if (rule instanceof CSSMediaRule && DARK_CONDITION.test(rule.conditionText)) parent.deleteRule(i);
        else if (rule instanceof CSSGroupingRule) dropDarkRules(rule);
    }
}

// Text in a control or a drawing is left alone: a link would break the one and not show in the other. The class gives a
// link in a formatted mail the color of the text around it, since the sender chose that text's background.
function linkAddresses(root: HTMLElement, find: typeof findLinks) {
    wrapText(root, 'a,style,script,title,textarea,button,select,svg,math', find, (address, { href }) => {
        const link = document.createElement('a');
        link.className = 'bare-address';
        link.setAttribute('href', href);
        link.textContent = address;
        return link;
    });
}

// A link in the Mail tab would put a stranger's page in place of the inbox. Only a #part of the mail itself stays here.
function openLinksInNewTab(root: HTMLElement) {
    for (const link of root.querySelectorAll('a:not([href^="#"]), area:not([href^="#"])')) {
        link.setAttribute('target', '_blank');
        link.setAttribute('rel', 'noopener noreferrer');
    }
    // Firefox follows a link on any part of a formula and ignores its target.
    for (const part of root.querySelectorAll('math, math *')) {
        part.removeAttribute('href');
        part.removeAttribute('xlink:href');
    }
}

// Reads the term literally and ignores case, because mail's ?q= landing has no find bar with options.
function highlightMatches(root: HTMLElement, term: string) {
    const regex = buildSearchRegex(term, { matchCase: false, wholeWord: false, regex: false });
    if (!regex) return;
    const findTerm = (text: string) =>
        [...text.matchAll(regex)].map((match) => ({ start: match.index, end: match.index + match[0].length }));
    const [firstMark] = wrapText(root, 'style,script,title', findTerm, (match) => {
        const mark = document.createElement('mark');
        mark.className = 'search-highlight';
        mark.textContent = match;
        return mark;
    });
    return firstMark;
}

// Puts each range `find` answers for a text node into the element `wrap` makes of it, and returns those elements in
// order. Text under a `skip` element stays: sanitized mail keeps its <style>, and an element in a rule breaks the CSS.
function wrapText<Range extends { start: number; end: number }>(
    root: HTMLElement,
    skip: string,
    find: (text: string) => Range[],
    wrap: (text: string, range: Range) => HTMLElement,
): HTMLElement[] {
    // A rejected element takes its whole subtree out of the walk, so deep nesting costs nothing per text node.
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) =>
        node instanceof Element && node.matches(skip) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    );
    const nodes: Text[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node instanceof Text) nodes.push(node);
    const elements: HTMLElement[] = [];
    for (const node of nodes) {
        // Read once, because Firefox copies the whole text on each read of `data`.
        const text = node.data;
        const ranges = find(text);
        if (ranges.length === 0) continue;
        const fragment = document.createDocumentFragment();
        let at = 0;
        for (const range of ranges) {
            const element = wrap(text.slice(range.start, range.end), range);
            elements.push(element);
            fragment.append(text.slice(at, range.start), element);
            at = range.end;
        }
        fragment.append(text.slice(at));
        node.replaceWith(fragment);
    }
    return elements;
}
