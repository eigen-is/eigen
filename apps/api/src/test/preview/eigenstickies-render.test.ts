import { describe, expect, test } from 'bun:test';
import { CARD_DESCRIPTION_CLASS } from '@workspace/lib/constants/card';
import { COLOR_SURFACE_CLASS, EIGEN_STICKIES_COLORS, softFill, softMark } from '@workspace/lib/constants/colors';
import type { AttachmentReference } from '@workspace/lib/types/drive-reference';
import { JSDOM } from 'jsdom';
import * as Y from 'yjs';
import { renderEigenstickiesPreviewBody } from '../../lib/preview/eigenstickies-render';
import { MAX_PREVIEW_BODY_BYTES } from '../../lib/preview/preview-marker';

// The body is live DOM in the overlay and in Drive's details, and every value on the board is a peer's write.
const COVER_URL = 'https://api.test/drive/o/m/thumb/f1.webp';
const SECOND_URL = 'https://api.test/drive/o/m/thumb/f2.webp';
const covers = new Map([
    ['photo.png', COVER_URL],
    ['second.png', SECOND_URL],
]);

// The utilities that tell the parts of a board apart.
const BOARD = '.flex-1';
const COLUMN = '.flex-col';
const HEADER = '.sticky.top-0';
const CARDS = '.space-y-2';
const CARD = '.eigen-block';
const TITLE = '.line-clamp-2';
const DESCRIPTION = '.max-h-24';
const PROGRESS = '.gap-2.opacity-60';
const ATTACHMENTS = '.opacity-50';

type Fields = Record<string, unknown>;

function card(fields: Fields = {}): Y.Map<unknown> {
    return new Y.Map<unknown>(Object.entries({ chatName: 'thread.eigenchat', ...fields }));
}

function column(title: unknown, taskIds: string[]): Y.Map<unknown> {
    return new Y.Map<unknown>([
        ['title', title],
        ['taskIds', Y.Array.from(taskIds)],
    ]);
}

// Through an update, as the transform loads a stored board: its roots arrive without a type.
function render(write: (doc: Y.Doc) => void) {
    const written = new Y.Doc();
    written.transact(() => write(written));
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(written));
    const { body, warnings } = renderEigenstickiesPreviewBody(doc, covers);
    const { document } = new JSDOM(body).window;
    const texts = (selector: string) => [...document.querySelectorAll(selector)].map((el) => el.textContent);
    return { body, warnings, document, texts };
}

function renderCards(cards: Record<string, unknown>) {
    return render((doc) => {
        for (const [id, value] of Object.entries(cards)) doc.getMap<unknown>('tasks').set(id, value);
        doc.getMap<unknown>('columns').set('c1', column('To Do', Object.keys(cards)));
        doc.getArray<string>('columnOrder').push(['c1']);
    });
}

const renderCard = (fields: Fields) => renderCards({ t1: card({ title: 'Card', ...fields }) });

describe('renderEigenstickiesPreviewBody', () => {
    test('draws the columns in board order, each with its title and its cards in order', () => {
        const { document, body } = render((doc) => {
            for (const id of ['a', 'b', 'c']) doc.getMap<unknown>('tasks').set(id, card({ title: `Card ${id}` }));
            const columns = doc.getMap<unknown>('columns');
            columns.set('c1', column('Done', ['a']));
            columns.set('c2', column('To Do', ['c', 'b']));
            columns.set('c3', column('Unlisted', []));
            doc.getArray<string>('columnOrder').push(['c2', 'c1']);
        });
        const drawn = [...document.querySelectorAll(COLUMN)].map((el) => [
            el.querySelector(HEADER)?.textContent,
            ...[...el.querySelectorAll(TITLE)].map((title) => title.textContent),
        ]);
        expect(drawn).toEqual([
            ['To Do', 'Card c', 'Card b'],
            ['Done', 'Card a'],
        ]);
        expect(body).not.toContain('Preview truncated');
    });

    test('draws ten columns and says the rest is cut', () => {
        const board = (count: number) =>
            render((doc) => {
                const ids = Array.from({ length: count }, (_, i) => `c${i}`);
                for (const id of ids) doc.getMap<unknown>('columns').set(id, column(id, []));
                doc.getArray<string>('columnOrder').push(ids);
            });
        expect(board(10).body).not.toContain('Preview truncated');
        const cut = board(11);
        expect(cut.texts(HEADER)).toEqual(Array.from({ length: 10 }, (_, i) => `c${i}`));
        // The marker's color survives the sanitizer, so the line reads in the dark theme too.
        const marker = cut.document.querySelector('.sticky.left-0 > div');
        expect(marker?.textContent).toContain('Preview truncated');
        expect(marker?.getAttribute('style')).toContain('color:var(--muted-foreground,#6b7280)');
    });

    test('draws thirty cards of a column and says the rest is cut, counting only what the board shows', () => {
        const cards = (count: number) =>
            Object.fromEntries(Array.from({ length: count }, (_, i) => [`t${i}`, card({ title: `Card ${i}` })]));
        const whole = renderCards({ hidden: card({ chatName: undefined }), ...cards(30) });
        expect(whole.texts(TITLE)).toHaveLength(30);
        expect(whole.body).not.toContain('Preview truncated');
        const cut = renderCards(cards(31));
        expect(cut.texts(TITLE)).toEqual(Array.from({ length: 30 }, (_, i) => `Card ${i}`));
        expect(cut.body).toContain('Preview truncated');
    });

    test('an empty board shows its empty columns', () => {
        const { texts } = renderCards({});
        expect(texts(HEADER)).toEqual(['To Do']);
        expect(texts(CARD)).toEqual([]);
    });

    // An empty body answers as no preview at all.
    test('a board without columns is a blank board, not an empty body', () => {
        const { document, warnings } = render(() => {});
        expect(document.querySelectorAll(BOARD)).toHaveLength(1);
        expect(document.body.textContent).toBe('');
        expect(warnings).toEqual([]);
    });

    test('skips what is no card and no column, and reads a field of the wrong type as empty', () => {
        const { texts } = render((doc) => {
            const tasks = doc.getMap<unknown>('tasks');
            tasks.set('scalar', 'not-a-card');
            tasks.set('threadless', new Y.Map<unknown>([['title', 'No thread']]));
            tasks.set('odd', card({ title: 7, description: {}, color: [], attachments: 'photo.png' }));
            tasks.set('fine', card({ title: 'Fine', attachments: [null, 42, 'photo.png'] }));
            const columns = doc.getMap<unknown>('columns');
            columns.set('c1', column(42, ['scalar', 'threadless', 'gone', 'odd', 'fine']));
            columns.set('c2', 'not-a-column');
            columns.set('c3', new Y.Map<unknown>([['taskIds', 'not-a-list']]));
            doc.getArray<string>('columnOrder').push(['c1', 'c2', 'constructor', 'c3']);
        });
        expect(texts(HEADER)).toEqual(['', '']);
        expect(texts(TITLE)).toEqual(['', 'Fine']);
        expect(texts(ATTACHMENTS)).toEqual(['1']);
    });

    test('is deterministic run to run', () => {
        const fields = { description: '<p>hi</p>', attachments: ['photo.png'] };
        expect(renderCard(fields).body).toBe(renderCard(fields).body);
    });

    test('byte guard replaces an oversized body with the truncated notice', () => {
        const { body, warnings } = renderCard({ title: 'x'.repeat(MAX_PREVIEW_BODY_BYTES) });
        expect(warnings.map((warning) => warning.code)).toEqual(['byte-guard-truncated']);
        expect(body).toContain('Preview truncated');
        expect(body.length).toBeLessThan(1000);
    });
});

describe('a card in the preview', () => {
    test('a colored card takes the fill, text and stripe of its color', () => {
        const color = EIGEN_STICKIES_COLORS[0][0].value;
        const drawn = renderCard({ color }).document.querySelector(CARD);
        expect(drawn?.className).toContain(COLOR_SURFACE_CLASS);
        expect(drawn?.getAttribute('style')).toBe(
            `--surface-bg:${softFill(color)};--surface-indicator:${softMark(color)}`,
        );
    });

    test.each([undefined, 'red', '#fff', '#ffedd4;background:url(https://evil.example/x)', '"><script>'])(
        'a color that is no #rrggbb leaves the card uncolored: %p',
        (color) => {
            const { document, body } = renderCard({ color });
            const drawn = document.querySelector(CARD);
            expect(drawn?.classList.contains('bg-card')).toBe(true);
            expect(drawn?.hasAttribute('style')).toBe(false);
            expect(body).not.toContain('evil.example');
        },
    );

    test('a title is text, whatever it holds', () => {
        const title = '<img src="https://evil.example/x.png" onerror="alert(1)"><b>Title</b> & "more"';
        const { document, texts } = render((doc) => {
            doc.getMap<unknown>('tasks').set('t1', card({ title }));
            doc.getMap<unknown>('columns').set('c1', column(title, ['t1']));
            doc.getArray<string>('columnOrder').push(['c1']);
        });
        expect(texts(HEADER)).toEqual([title]);
        expect(texts(TITLE)).toEqual([title]);
        expect(document.querySelectorAll('img, b')).toHaveLength(0);
    });

    // Nothing in a preview takes a click or the focus, so Space still closes it, and a screen reader reads the text.
    test('a description keeps the tags a card form writes, and a link only its text', () => {
        const { document } = renderCard({
            description:
                '<p><strong>Bold</strong> <a target="_blank" rel="noopener" href="https://eigen.is">link</a></p><ol><li><p>One</p></li></ol>',
        });
        const description = document.querySelector(DESCRIPTION);
        expect(description?.className).toBe(CARD_DESCRIPTION_CLASS);
        expect(description?.hasAttribute('inert')).toBe(false);
        expect(description?.innerHTML).toBe('<p><strong>Bold</strong> <a>link</a></p><ol><li><p>One</p></li></ol>');
    });

    test('a bare card draws its title and nothing else', () => {
        const { document } = renderCard({ description: '<script>alert(1)</script>', attachments: [] });
        expect(document.querySelector(CARD)?.innerHTML).toBe('<div class="line-clamp-2">Card</div>');
        // A description without a checklist shows no progress.
        expect(renderCard({ description: '<p>text</p>' }).texts(PROGRESS)).toEqual([]);
    });

    test('a hostile description keeps its text and loses everything that runs, fetches or restyles', () => {
        const { document, body } = renderCard({
            description:
                '<p style="position:fixed" class="eigen-block" id="x" onclick="alert(1)" data-search-anchor="x" aria-hidden="true">kept</p>' +
                '<script>alert(1)</script><style>body{display:none}</style>' +
                '<img src="https://evil.example/x.png"><svg><image href="https://evil.example/y.svg"/></svg>' +
                '<a href="javascript:alert(1)">link</a><iframe src="https://evil.example"></iframe>',
        });
        const description = document.querySelector(DESCRIPTION);
        expect(description?.textContent).toBe('keptlink');
        expect(
            description?.querySelectorAll(
                '[style], [class], [id], [onclick], [data-search-anchor], [aria-hidden], [href], img, svg',
            ),
        ).toHaveLength(0);
        expect(body).not.toMatch(/evil\.example|javascript:|alert|display:none/);
    });

    test('a description whose markup closes its own wrappers stays inside its card', () => {
        const breakout =
            '<li><div><section><li>x</li></section></div><a href="https://evil.example">out</a><input></li>';
        const { document } = renderCards({
            t1: card({ description: breakout.repeat(5) }),
            t2: card({ title: 'Next' }),
        });
        expect(document.querySelectorAll(`${CARDS} > ${CARD}`)).toHaveLength(2);
        expect(document.querySelectorAll('a')).toHaveLength(5);
        expect(document.querySelectorAll('a[href], input:not([inert])')).toHaveLength(0);
        const kept = renderCard({ description: '<li>a</li><ul><li>b</li></ul><li>c</li>' });
        expect(kept.texts('li')).toEqual(['b']);
        expect(kept.texts(DESCRIPTION)).toEqual(['abc']);
    });

    test('a checklist keeps its boxes and shows how far it is done', () => {
        const item = (checked: boolean, text: string) =>
            `<li data-checked="${checked}" data-type="taskItem"><label><input type="checkbox"${checked ? ' checked="checked"' : ''}><span></span></label><div><p>${text}</p></div></li>`;
        const { document, texts } = renderCard({
            description: `<ul data-type="taskList">${item(true, 'A')}${item(false, 'B')}${item(false, 'C')}</ul>`,
        });
        const boxes = [...document.querySelectorAll('ul[data-type="taskList"] > li[data-checked] > label > input')];
        expect(
            boxes.map((box) => [box.getAttribute('type'), box.hasAttribute('checked'), box.hasAttribute('inert')]),
        ).toEqual([
            ['checkbox', true, true],
            ['checkbox', false, true],
            ['checkbox', false, true],
        ]);
        expect(texts('li > div > p')).toEqual(['A', 'B', 'C']);
        expect(texts(PROGRESS)).toEqual(['1/3']);
        expect(document.querySelector(`${PROGRESS} .h-full`)?.getAttribute('style')).toBe('width:33%');
    });

    test.each([
        'type="password"',
        'type="submit" value="Sign in"',
        'type="image" src="https://evil.example/i.png"',
        '',
    ])('an input is always an inert checkbox: %p', (attributes) => {
        const { document, body } = renderCard({ description: `<p>x</p><input ${attributes} name="q" autofocus>` });
        const inputs = [...document.querySelectorAll('input')].map((input) => input.outerHTML);
        expect(inputs).toEqual(['<input type="checkbox" inert="">']);
        expect(body).not.toContain('evil.example');
    });

    test('the cover is the first attachment with a thumbnail, and every attachment counts', () => {
        const reference: AttachmentReference = {
            type: 'reference',
            ownerId: 'o1',
            mountId: 'm1',
            id: 'p1',
            name: 'second.png',
            driveType: 'file',
            mimeType: 'image/png',
        };
        const { document, texts } = renderCard({ attachments: [reference, 'plan.pdf', 'photo.png', 'second.png'] });
        const images = [...document.querySelectorAll('img')];
        expect(
            images.map((img) => [img.getAttribute('src'), img.getAttribute('alt'), img.getAttribute('loading')]),
        ).toEqual([[COVER_URL, '', 'lazy']]);
        expect(texts(ATTACHMENTS)).toEqual(['4']);
    });

    test('a card whose files have no thumbnail shows only their count', () => {
        const { document, texts } = renderCard({ attachments: ['plan.pdf', 'constructor'] });
        expect(document.querySelectorAll('img')).toHaveLength(0);
        expect(texts(ATTACHMENTS)).toEqual(['2']);
    });
});
