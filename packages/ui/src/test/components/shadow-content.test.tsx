// The client never rewrites the CSS text the server sanitized. The server refuses a `<style>` on tokens
// (`url(`, `@import`), so deleting a span of text can splice the halves around it into the very token it
// refused: `ur` + `@media (prefers-color-scheme: dark){}` + `l(https://…)`. The unwanted color-scheme
// rules go through the CSSOM instead, where a split token is parsed as the garbage it is.
//
// The shadow root is closed, so the test borrows `attachShadow` to read what the component built.
import { expect, test } from 'bun:test';
import { installHappyDom } from '../happy-dom';

installHappyDom();

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { ShadowContent } = await import('../../components/shadow-content');

const URL_SPLIT =
    '<style>p{background:ur@media (prefers-color-scheme: dark){}l(https://example.com/eigen-tracking-pixel.png)}</style><p>hello</p>';
const IMPORT_SPLIT =
    '<style>@imp@media (prefers-color-scheme: dark){}ort url(https://example.com/evil.css);</style><p>hello</p>';

// Every rule the shadow root holds, the nested ones included.
function ruleTexts(root: ShadowRoot): string[] {
    const texts: string[] = [];
    const walk = (rules: CSSRuleList) => {
        for (const rule of rules) {
            texts.push(rule.cssText);
            if (rule instanceof CSSGroupingRule) walk(rule.cssRules);
        }
    };
    for (const style of root.querySelectorAll('style')) if (style.sheet) walk(style.sheet.cssRules);
    return texts;
}

function render(
    content: string,
    props: { contentType?: 'html' | 'text'; highlightTerm?: string } = {},
): { body: Element; rules: string[]; styleTexts: string[]; cleanup: () => void } {
    const attach = HTMLElement.prototype.attachShadow;
    const captured: { root: ShadowRoot | null } = { root: null };
    HTMLElement.prototype.attachShadow = function attachShadowSpy(init: ShadowRootInit) {
        captured.root = attach.call(this, init);
        return captured.root;
    };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
        act(() => root.render(createElement(ShadowContent, { content, contentType: 'html', ...props })));
    } finally {
        HTMLElement.prototype.attachShadow = attach;
    }
    const shadowRoot = captured.root;
    if (!shadowRoot) throw new Error('the component attached no shadow root');
    const body = shadowRoot.querySelector('.shadow-content-container');
    if (!body) throw new Error('the shadow root holds no content');
    return {
        body,
        rules: ruleTexts(shadowRoot),
        styleTexts: [...shadowRoot.querySelectorAll('.shadow-content-container style')].map(
            (style) => style.textContent ?? '',
        ),
        cleanup: () => {
            act(() => root.unmount());
            container.remove();
        },
    };
}

test('a split url( token in a sanitized <style> is never reassembled', () => {
    const { rules, cleanup } = render(URL_SPLIT);
    expect(rules.some((text) => text.includes('example.com'))).toBe(false);
    cleanup();
});

test('the CSS text of a sanitized <style> is handed through untouched', () => {
    for (const content of [URL_SPLIT, IMPORT_SPLIT]) {
        const { styleTexts, cleanup } = render(content);
        expect(styleTexts).toEqual([content.slice('<style>'.length, content.indexOf('</style>'))]);
        cleanup();
    }
});

test('an HTML mail draws on a light canvas and drops its dark rules whatever the app theme, nested ones included', () => {
    document.documentElement.classList.add('dark');
    const { rules, cleanup } = render(
        '<style>@supports (display:grid){@media (prefers-color-scheme: dark){p{color:#fff}}}@media (prefers-color-scheme: light){p{color:#000}}</style><p>hi</p>',
    );
    expect(rules.some((text) => text.includes('prefers-color-scheme: dark'))).toBe(false);
    expect(rules.some((text) => text.includes('prefers-color-scheme: light'))).toBe(true);
    cleanup();
    document.documentElement.classList.remove('dark');
});

test('a heading in mail takes its weight from the type scale', () => {
    const { rules, cleanup } = render('<h2>Heading</h2>');
    const heading = rules.find((text) => text.startsWith('h1, h2'));
    expect(heading).toContain('font-weight: var(--font-weight-medium)');
    cleanup();
});

test('a quote has a line at its left unless the sender styled it', () => {
    const { body, cleanup } = render(
        '<blockquote>quoted</blockquote><blockquote style="margin: 0 0 0 40px; border: none">indented</blockquote>',
    );
    const [quoted, indented] = [...body.querySelectorAll('blockquote')].map((quote) => getComputedStyle(quote));
    expect(quoted?.borderLeftWidth).toBe('3px');
    expect(quoted?.marginLeft).toBe('0px');
    expect(indented?.fontStyle).not.toBe('italic');
    expect(indented?.marginLeft).toBe('40px');
    cleanup();
});

const OUT = 'target="_blank" rel="noopener noreferrer"';
const LINK = (address: string) => `<a class="bare-address" href="${address}" ${OUT}>${address}</a>`;

test.each([
    [
        'the text before and after it stays',
        '<p>See https://example.com/a.</p>',
        `<p>See ${LINK('https://example.com/a')}.</p>`,
    ],
    [
        'line breaks end an address',
        '<p>one<br>https://example.com/a<br>https://example.com/b\ntwo</p>',
        `<p>one<br>${LINK('https://example.com/a')}<br>${LINK('https://example.com/b')}\ntwo</p>`,
    ],
    [
        'a skipped element ends only itself',
        '<p><button>Go</button> https://example.com/a</p>',
        `<p><button>Go</button> ${LINK('https://example.com/a')}</p>`,
    ],
])('a bare web address in an HTML mail is a link: %s', (_name, content, expected) => {
    const { body, cleanup } = render(content);
    expect(body.innerHTML).toBe(expected);
    cleanup();
});

test('a bare address takes the color of the text around it only in a formatted mail', () => {
    for (const [contentType, colored] of [
        ['html', true],
        ['text', false],
    ] as const) {
        const { rules, cleanup } = render('https://example.com/a', { contentType });
        expect(rules.some((text) => /^a\.bare-address .*color: inherit/.test(text))).toBe(colored);
        cleanup();
    }
});

test.each([
    [
        'an address that is a link already',
        `<p><a href="https://example.com/x" ${OUT}><b>https://example.com/a</b></a></p>`,
    ],
    ['a style rule', '<style>/* https://example.com/a */ p { color: red; }</style><p>hi</p>'],
    ['a button', '<button>https://example.com/a</button>'],
    ['a text box', '<textarea>https://example.com/a</textarea>'],
    ['a drawing', '<svg><text>https://example.com/a</text></svg>'],
])('no link is made of %s', (_name, content) => {
    const { body, cleanup } = render(content);
    expect(body.innerHTML).toBe(content);
    cleanup();
});

test.each([
    ['a link without a target', '<a href="https://example.com/">x</a>', `<a href="https://example.com/" ${OUT}>x</a>`],
    [
        'a link with a target of its own',
        '<a href="https://example.com/" target="_top" rel="opener">x</a>',
        `<a href="https://example.com/" ${OUT}>x</a>`,
    ],
    [
        'an area of an image map',
        '<map name="m"><area href="https://example.com/"></map>',
        `<map name="m"><area href="https://example.com/" ${OUT}></map>`,
    ],
    ['an email address', '<a href="mailto:a@example.com">x</a>', `<a href="mailto:a@example.com" ${OUT}>x</a>`],
])("the sender's link never opens in the Mail tab: %s", (_name, content, expected) => {
    const { body, cleanup } = render(content);
    expect(body.innerHTML).toBe(expected);
    cleanup();
});

test('a link to a part of the mail itself opens no new tab', () => {
    const { body, cleanup } = render('<a href="#part">x</a>');
    expect(body.innerHTML).toBe('<a href="#part">x</a>');
    cleanup();
});

test('a formula keeps its shape and is no link, since a browser would open it in the Mail tab', () => {
    const { body, cleanup } = render(
        '<math href="https://example.com/"><mi href="https://example.com/">x</mi><mi xlink:href="https://example.com/">y</mi></math>',
    );
    expect(body.innerHTML).toBe('<math><mi>x</mi><mi>y</mi></math>');
    cleanup();
});

test('a plain-text mail keeps its lines and blank lines, and links every kind of address', () => {
    const content = 'Hi <b>Ann</b>,\n\n\n  see www.example.com or mail ann@example.com.\n';
    const { body, cleanup } = render(content, { contentType: 'text' });
    expect(body.textContent).toBe(content);
    expect([...body.querySelectorAll('a')].map((link) => [link.href, link.textContent, link.target])).toEqual([
        ['http://www.example.com/', 'www.example.com', '_blank'],
        ['mailto:ann@example.com', 'ann@example.com', '_blank'],
    ]);
    expect(body.getAttribute('style')).toContain('white-space: pre-wrap');
    cleanup();
});

test('a search term is marked in a plain-text mail, inside a link too', () => {
    const { body, cleanup } = render('A report: https://example.com/report', {
        contentType: 'text',
        highlightTerm: 'report',
    });
    expect([...body.querySelectorAll('mark')].map((mark) => mark.parentElement?.localName)).toEqual(['div', 'a']);
    cleanup();
});

test('a search term is marked inside an address and in the text, and never in a style', () => {
    const { body, styleTexts, cleanup } = render(
        '<style>.report { color: red; }</style><p>The Report: https://example.com/report/1</p>',
        { highlightTerm: 'report' },
    );
    expect([...body.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['Report', 'report']);
    const link = body.querySelector('a');
    expect(link?.getAttribute('href')).toBe('https://example.com/report/1');
    expect(link?.querySelector('mark')?.textContent).toBe('report');
    expect(link?.textContent).toBe('https://example.com/report/1');
    expect(styleTexts).toEqual(['.report { color: red; }']);
    cleanup();
});

test('a search term is read literally, and in any case', () => {
    const { body, cleanup } = render('C++ (Beta) or c++ (beta), and Cxx', {
        contentType: 'text',
        highlightTerm: 'c++ (beta)',
    });
    expect([...body.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['C++ (Beta)', 'c++ (beta)']);
    cleanup();
});

test('a search term is marked before the mail is attached, and the first mark is scrolled to once', () => {
    const attach = HTMLElement.prototype.attachShadow;
    const scroll = Element.prototype.scrollIntoView;
    const changes = new MutationObserver(() => {});
    const scrolled: Element[] = [];
    HTMLElement.prototype.attachShadow = function observeShadow(init: ShadowRootInit) {
        const root = attach.call(this, init);
        changes.observe(root, { childList: true, subtree: true });
        return root;
    };
    Element.prototype.scrollIntoView = function recordScroll() {
        scrolled.push(this);
    };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
        act(() =>
            root.render(
                createElement(ShadowContent, {
                    content: 'A report: https://example.com/report',
                    contentType: 'text',
                    highlightTerm: 'report',
                }),
            ),
        );
    } finally {
        HTMLElement.prototype.attachShadow = attach;
        Element.prototype.scrollIntoView = scroll;
    }

    // A browser lays the mail out again for each node that changes once it is attached.
    const inside = changes.takeRecords().filter((record) => !(record.target instanceof ShadowRoot));
    expect(inside.map((record) => record.target.nodeName)).toEqual([]);
    expect(scrolled.map((element) => [element.localName, element.parentElement?.localName])).toEqual([['mark', 'div']]);
    act(() => root.unmount());
    container.remove();
});
