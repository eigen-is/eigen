import { describe, expect, test } from 'bun:test';
import { MAX_HTML_BYTES } from '@workspace/lib/vector';
import { MAX_PPTX_WORK, readPptx } from '../../../../lib/import/slides/pptx/from-pptx';
import { box, buildPptx, para, pptxParts, rel, run, sp, zipParts } from '../../../fixtures/pptx';

// A slide's speaker notes come from the body of its notes page. The part is untrusted: what it breaks costs the notes,
// never the deck.

const OPTIONS = { maxMediaBytes: 1024 };
const body = (text: string) => sp({ ph: '<p:ph type="body" idx="1"/>', text });
const slide = { shapes: sp({ xfrm: box(0, 0, 100, 100), txBox: true, text: para('kept') }) };
const read = (bytes: Uint8Array) =>
    readPptx(bytes, OPTIONS).slides.map(({ notes, elements }) => [notes, elements.length]);

describe("a slide's notes", () => {
    test('are its paragraphs with their marks, links and lists, without the empty lines at the end', () => {
        const bullet = (text: string, lvl = 0) =>
            `<a:p><a:pPr lvl="${lvl}"><a:buChar char="•"/></a:pPr>${run(text)}</a:p>`;
        const link = run('site', '', '<a:hlinkClick r:id="rIdSite"/>');
        const text = `${para('Welcome')}<a:p/><a:p>${run('one')}<a:br/>${run('two', ' b="1" sz="4000"')} ${link}</a:p>${bullet('a')}${bullet('b', 1)}<a:p/>${para('\u00a0 ', ' b="1"')}<a:p><a:br/></a:p><a:p/>`;
        const notesRels = rel('rIdSite', 'hyperlink', 'https://example.com', true);
        const { slides, warnings } = readPptx(
            buildPptx({ slides: [{ ...slide, notes: body(text), notesRels }, slide] }),
            OPTIONS,
        );
        expect(slides.map(({ notes }) => notes)).toEqual([
            '<p>Welcome</p><p></p><p>one<br><strong>two</strong><a href="https://example.com">site</a></p><ul><li><p>a</p><ul><li><p>b</p></li></ul></li></ul>',
            '',
        ]);
        expect(warnings).toEqual([]);
    });

    test('keep a mark that all of their text has', () => {
        const text = `<a:p>${run('all bold', ' b="1" u="sng"')}</a:p>`;
        expect(read(buildPptx({ slides: [{ ...slide, notes: body(text) }] }))).toEqual([
            ['<p><strong><u>all bold</u></strong></p>', 1],
        ]);
    });

    test('are none when no paragraph holds text', () => {
        expect(read(buildPptx({ slides: [{ ...slide, notes: body('<a:p/><a:p><a:br/></a:p>') }] }))).toEqual([['', 1]]);
    });

    test('are not what the other placeholders of the page hold', () => {
        const others = ['sldImg', 'hdr', 'dt', 'ftr', 'sldNum']
            .map((type) => sp({ ph: `<p:ph type="${type}"/>`, text: para(type) }))
            .join('');
        expect(read(buildPptx({ slides: [{ ...slide, notes: others + body(para('Mine')) }] }))).toEqual([
            ['<p>Mine</p>', 1],
        ]);
        expect(read(buildPptx({ slides: [{ ...slide, notes: others }] }))).toEqual([['', 1]]);
    });

    const PART = 'ppt/notesSlides/notesSlide1.xml';
    test.each([
        ['missing', (parts: Record<string, string | Uint8Array>) => void delete parts[PART]],
        ['no XML', (parts: Record<string, string | Uint8Array>) => void (parts[PART] = '<p:notes')],
        [
            'typed as another part',
            (parts: Record<string, string | Uint8Array>) =>
                void (parts['[Content_Types].xml'] = String(parts['[Content_Types].xml']).replace(
                    'notesSlide+xml',
                    'comments+xml',
                )),
        ],
    ])('are none when their part is %s, and the slide comes in', (_name, damage) => {
        const parts = pptxParts({ slides: [{ ...slide, notes: body(para('Lost')) }] });
        damage(parts);
        expect(read(zipParts(parts))).toEqual([['', 1]]);
    });

    // 500 slides may name one notes part: each writes the text again, and none reads it again.
    test('are cut to their cap, and weigh on the deck for every slide that shows them', () => {
        const deck = (slides: number) => {
            const [first, ...rest] = Array.from({ length: slides }, (_, i) =>
                i === 0
                    ? { notes: body(para('x'.repeat(MAX_HTML_BYTES + 1))) }
                    : { rels: rel('rId9', 'notesSlide', '../notesSlides/notesSlide1.xml') },
            );
            return buildPptx({ slides: [first, ...rest] });
        };
        const slides = readPptx(deck(300), OPTIONS).slides;
        expect([slides[0].notes.length, slides[299].notes.length]).toEqual([MAX_HTML_BYTES, MAX_HTML_BYTES]);
        expect(() => readPptx(deck(500), OPTIONS)).toThrow('too large');
    });

    test(`spend the read's ${MAX_PPTX_WORK} units of work by their characters`, () => {
        const pptx = buildPptx({ slides: [{ notes: body(para('x'.repeat(MAX_PPTX_WORK + 1))) }] });
        expect(() => readPptx(pptx, OPTIONS)).toThrow('too large');
    });
});
