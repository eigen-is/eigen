// Replace and Replace all in Docs and Drive's Markdown editor: the new text keeps the formatting of the text it replaces,
// a link included, as a link would otherwise end where the match ends with it.
import { afterEach, expect, test } from 'bun:test';
import { Editor } from '@tiptap/core';
import { getDocExtensions } from '@workspace/lib/docs/eigendoc';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const { createElement } = await import('react');
const { useProseMirrorSearchController } = await import('../../../components/search/prosemirror-search-controller');
const { SearchHighlight } = await import('../../../components/search/prosemirror-search-highlight');

let unmount = async () => {};
afterEach(() => unmount());

const OPTIONS = { matchCase: false, wholeWord: false, regex: false };
const LINK = '<a href="https://eigen.is">';

async function open(content: string) {
    const editor = new Editor({ extensions: [...getDocExtensions(), SearchHighlight], content });
    const found: { controller?: ReturnType<typeof useProseMirrorSearchController> } = {};
    function Probe() {
        found.controller = useProseMirrorSearchController(editor, true);
        return null;
    }
    ({ unmount } = await renderInDocument(createElement(Probe)));
    if (!found.controller) throw new Error('no controller');
    // Each run of text, with the marks on it.
    const runs = () => {
        const out: [string | undefined, string[]][] = [];
        editor.state.doc.descendants((node) => {
            if (node.isText) out.push([node.text, node.marks.map((mark) => mark.attrs['href'] ?? mark.type.name)]);
        });
        return out;
    };
    return { controller: found.controller, runs };
}

const CASES: [string, string, [string, string[]][]][] = [
    [
        'a whole link',
        `<p>see ${LINK}Acme</a> now</p>`,
        [
            ['see ', []],
            ['Eigen', ['https://eigen.is']],
            [' now', []],
        ],
    ],
    [
        "a link's last word",
        `<p>${LINK}the Acme</a> now</p>`,
        [
            ['the Eigen', ['https://eigen.is']],
            [' now', []],
        ],
    ],
    [
        'bold text',
        '<p><strong>Acme</strong> now</p>',
        [
            ['Eigen', ['bold']],
            [' now', []],
        ],
    ],
    [
        'plain text before a link',
        `<p>Acme${LINK}docs</a></p>`,
        [
            ['Eigen', []],
            ['docs', ['https://eigen.is']],
        ],
    ],
];

test.each(CASES)('Replace keeps %s as it was', async (_case, content, expected) => {
    const { controller, runs } = await open(content);
    const [match] = controller.search('Acme', OPTIONS);
    controller.replace?.(match?.id ?? '', 'Acme', 'Eigen', OPTIONS, false);
    expect(runs()).toEqual(expected);
});

test.each(CASES)('Replace all keeps %s as it was', async (_case, content, expected) => {
    const { controller, runs } = await open(content);
    expect(controller.replaceAll?.('Acme', 'Eigen', OPTIONS, false).replaced).toBe(1);
    expect(runs()).toEqual(expected);
});

test('Replace all with nothing deletes every match', async () => {
    const { controller, runs } = await open(`<p>${LINK}Acme</a>, Acme</p>`);
    expect(controller.replaceAll?.('Acme', '', OPTIONS, false).replaced).toBe(2);
    expect(runs()).toEqual([[', ', []]]);
});
