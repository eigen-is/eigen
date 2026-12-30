// Excel and Google wrap text only: a number too wide for its column stays on one line, rounded or as a row of #.

import { beforeEach, describe, expect, test } from 'bun:test';
import { getFontFamily } from '@workspace/lib/constants/fonts';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clearMeasureTextCache, defaultFont, getFontSet, getMeasureText } from '../../../state/modules/fonts';
import type { CellTextParts } from '../../../state/modules/text';
import { getCellTextInfo } from '../../../state/modules/text';
import { reader, workbookOf } from '../../book';

installHappyDom();

const DATE = 'yyyy-MM-dd';

type Measure = (text: string, font: string) => { width: number; ascent: number; descent: number };

const fixedGlyphs: Measure = (text) => ({ width: text.length * 7, ascent: 8, descent: 3 });

function measuringCanvas(measure = fixedGlyphs): CanvasRenderingContext2D {
    const canvas = {
        font: '11px Arial',
        textAlign: 'start',
        textBaseline: 'alphabetic',
        save: () => {},
        restore: () => {},
        measureText: (text: string) => {
            const { width, ascent, descent } = measure(text, canvas.font);
            return { width, actualBoundingBoxAscent: ascent, actualBoundingBoxDescent: descent };
        },
    };
    return canvas as unknown as CanvasRenderingContext2D;
}

function layout(parts: CellTextParts) {
    return getCellTextInfo(parts, measuringCanvas(), { cellWidth: 40, cellHeight: 60 });
}

describe('state/modules/text — getCellTextInfo wrap', () => {
    beforeEach(() => {
        clearMeasureTextCache();
    });

    test('a wrapped number too wide for its column stays on one line', () => {
        const info = layout({ value: 28254.75, display: '28254.75', look: { tb: '2' } });
        expect(info?.values.map((word) => word.content)).toEqual(['28255']);
    });

    test('wrapped text in the same column still breaks across lines', () => {
        const info = layout({ value: 'abc defgh ij', display: 'abc defgh ij', look: { tb: '2' } });
        expect(info?.values.length).toBeGreaterThan(1);
    });

    test('a wrapped date stays on one line', () => {
        const info = layout({ value: 45000, display: '2023-03-15', look: { tb: '2', fa: DATE } });
        expect(info?.values.map((word) => word.content)).toEqual(['#####']);
    });

    test('the text drawn is the display, and a cell that shows none lays out nothing', () => {
        const info = layout({ value: 0.5, display: '50%', look: {} });
        expect(info?.values.map((word) => word.content)).toEqual(['50%']);
        expect(layout({ value: '', display: '', look: { tb: '2' } })).toBeNull();
        expect(layout({ value: null, display: '', look: {} })).toBeNull();
    });
});

// A plain cell lays out as one run in its look, so plain and rich text wrap alike, as in Excel and Google: a line break
// always breaks, a line breaks after a space, and a word longer than the line breaks before the character that passes it.
describe('state/modules/text — one wrap layout', () => {
    beforeEach(() => {
        clearMeasureTextCache();
    });

    // The text of each line, in a cell of 40 px unless given: five 7 px characters and the 2 px of padding.
    function linesOf(parts: CellTextParts, cellWidth = 40, option: { cellHeight?: number } = { cellHeight: 1000 }) {
        const info = getCellTextInfo(parts, measuringCanvas(), { cellWidth, ...option });
        const byLine = new Map<number, string>();
        for (const word of info?.values ?? []) {
            byLine.set(word.splitIndex ?? 0, (byLine.get(word.splitIndex ?? 0) ?? '') + word.content);
        }
        return [...byLine.values()];
    }
    const plain = (text: string): CellTextParts => ({ value: text, display: text, look: { tb: '2' } });
    const rich = (text: string): CellTextParts => ({
        value: text,
        display: text,
        look: { tb: '2' },
        runs: [{ v: text }],
    });

    test('a line break in a plain wrapped cell starts a line, and two start an empty one', () => {
        expect(linesOf(plain('ab\ncd'))).toEqual(['ab', 'cd']);
        expect(linesOf(plain('a\r\n\r\nb'))).toEqual(['a', '', 'b']);
        // A last line break opens a line as tall as the others, as Excel fits the row to it; no text has no height.
        const inked = measuringCanvas((text) => ({ width: text.length * 7, ascent: text ? 8 : 0, descent: 3 }));
        const height = (text: string) => getCellTextInfo(plain(text), inked, { cellWidth: 40 })?.textHeightAll ?? 0;
        expect(height('a\nb\n')).toBe(height('a\nb\nc'));
    });

    test('a word longer than the line breaks before the character that passes it, plain or rich', () => {
        for (const parts of [plain, rich]) {
            expect(linesOf(parts('abcdefghijkl'))).toEqual(['abcde', 'fghij', 'kl']);
            // 35 px of text and its 2 px of padding pass a 36 px cell.
            expect(linesOf(parts('abcdef'), 36)).toEqual(['abcd', 'ef']);
            expect(linesOf(parts('ab cdefghijklmn'))).toEqual(['ab ', 'cdefg', 'hijkl', 'mn']);
        }
        const split = getCellTextInfo(plain('abcdefghijkl'), measuringCanvas(), { cellWidth: 40, cellHeight: 1000 });
        expect(split?.values.map((word) => word.width)).toEqual([35, 35, 14]);
        const runs = [{ v: 'ab', bl: 1 }, { v: 'cdefgh' }];
        expect(linesOf({ value: 'abcdefgh', display: 'abcdefgh', look: { tb: '2' }, runs })).toEqual(['abcde', 'fgh']);
    });

    test('plain and rich text in one look lay out alike', () => {
        const texts = ['aa bb cc dd', 'ab  cd\nefghijk l', ' a b c d e f', '中文中文中文中文', 'abc—defg hi'];
        for (const text of texts) expect(linesOf(rich(text))).toEqual(linesOf(plain(text)));
    });

    test('a boolean in a wrapped cell draws on one line, as a number does', () => {
        expect(linesOf({ value: true, display: 'TRUE', look: { tb: '2' } }, 20)).toEqual(['TRUE']);
        expect(linesOf({ value: false, display: 'FALSE', look: { tb: '2' } }, 20)).toEqual(['FALSE']);
    });

    // A Cyrillic or accented word wraps whole, as a Latin one does.
    test('a line breaks after a CJK character or a dash, never inside a word of another script', () => {
        expect(linesOf(plain('abcd привет'), 60)).toEqual(['abcd ', 'привет']);
        expect(linesOf(plain('ab łódź'), 40)).toEqual(['ab ', 'łódź']);
        expect(linesOf(plain('ab 中文中文'))).toEqual(['ab 中文', '中文']);
        expect(linesOf(plain('abcdef—ghij'), 60)).toEqual(['abcdef—', 'ghij']);
        // The hyphen too, as Excel and Chrome break after it.
        expect(linesOf(plain('abcdef-ghij'), 60)).toEqual(['abcdef-', 'ghij']);
    });

    // The tall T and the deep ( set the line's height together, as the canvas measures a whole line.
    test('a line is as tall as its highest ascent and its deepest descent', () => {
        const canvas = measuringCanvas((text) => ({
            width: text.length * 7,
            ascent: text.includes('T') ? 9 : 8,
            descent: text.includes('(') ? 7 : 3,
        }));
        const info = getCellTextInfo(plain('T ('), canvas, { cellWidth: 100, cellHeight: 100 });
        expect(info?.textHeightAll).toBe(16);
    });

    test('a long word never splits a character in two', () => {
        expect(linesOf(plain('😀😀😀😀😀'))).toEqual(['😀😀', '😀😀', '😀']);
    });

    // The painter lays out only what a short row shows of a long cell; the row fit on typing reads every line.
    test('a level wrapped cell lays out the lines its height holds, and all of them without a height', () => {
        const text = 'aaaa '.repeat(100);
        for (const parts of [plain, rich]) {
            expect(linesOf(parts(text), 40, { cellHeight: 60 }).length).toBeLessThan(10);
            expect(linesOf(parts(text), 40, {})).toHaveLength(100);
        }
    });

    // A peer or a file may put a long text in a short row: the painter reads only the words of the lines it shows, so
    // 64 times the text costs about what the short one does, where reading it whole cost 36 times as much.
    test('a short row lays out a long wrapped cell at the cost of the lines it shows', async () => {
        const canvas = measuringCanvas();
        const row = (copies: number) => {
            const text = 'ab cd\n'.repeat(copies);
            return {
                run: () => {
                    for (let round = 0; round < 3000; round += 1) {
                        for (const parts of [plain(text), rich(text)]) {
                            getCellTextInfo(parts, canvas, { cellWidth: 40, cellHeight: 19 });
                        }
                    }
                },
            };
        };
        expect(await costRatio(row(1024), row(16))).toBeLessThan(4);
    });

    // The painter colors a plain cell from its look, a rule or a [Red] format; only a rich run carries its own color.
    test("a plain wrapped cell draws in the painter's color and its look's underline", () => {
        const info = getCellTextInfo(
            { value: 'aa bb cc', display: 'aa bb cc', look: { tb: '2', un: 1 } },
            measuringCanvas(),
            { cellWidth: 40, cellHeight: 60 },
        );
        expect(info?.values.length).toBe(2);
        for (const word of info?.values ?? []) {
            expect(typeof word.style).toBe('string');
            expect(word.inline).not.toBe(true);
            expect(word.underLine).toHaveLength(1);
        }
    });
});

// Excel never paints a number, a date or an error cut on one side: a General number rounds to fit, anything else is a
// row of #. Text still spills.
describe('state/modules/text — getCellTextInfo number too wide', () => {
    beforeEach(() => {
        clearMeasureTextCache();
    });

    const drawn = (parts: CellTextParts) => layout(parts)?.values.map((word) => word.content);

    test('a date wider than its cell fills the cell with #, inside its padding', () => {
        expect(drawn({ value: 46357, display: '2026-12-01', look: { fa: DATE } })).toEqual(['#####']);
        expect(layout({ value: 46357, display: '2026-12-01', look: { fa: DATE } })?.textLeftAll).toBe(40 - 35 - 2);
    });

    // 35 px of text and its 2 px of padding pass a 36 px cell, whose 32 px inside the padding hold four 7 px #; a
    // 38 px cell draws it whole, as it is cut nowhere.
    test('a number is hashed only where it would be cut, with as many # as fit inside the padding', () => {
        const drawnIn = (cellWidth: number) =>
            getCellTextInfo({ value: 12345, display: '12345', look: { fa: '0' } }, measuringCanvas(), {
                cellWidth,
                cellHeight: 60,
            })?.values.map((word) => word.content);
        expect(drawnIn(36)).toEqual(['####']);
        expect(drawnIn(38)).toEqual(['12345']);
    });

    test('a number that fits, text that does not and a turned number are drawn as they are', () => {
        expect(drawn({ value: 12345, display: '12345', look: {} })).toEqual(['12345']);
        expect(drawn({ value: 'long text', display: 'long text', look: {} })).toEqual(['long text']);
        expect(drawn({ value: 46357, display: '2026-12-01', look: { rt: 45, fa: DATE } })).toEqual(['2026-12-01']);
    });

    test('the overflow scan still reads the width of the number itself', () => {
        const info = getCellTextInfo(
            { value: 46357, display: '2026-12-01', look: { fa: DATE } },
            measuringCanvas(),
            {},
        );
        expect(info?.textWidthAll).toBe(70);
    });

    // A 40 px cell holds five 7 px characters: 35 px of text and its 2 px of padding.
    test('a General number drops its decimals to fit, as Excel does', () => {
        expect(drawn({ value: 28254.75, display: '28254.75', look: {} })).toEqual(['28255']);
        expect(drawn({ value: 12.5, display: '12.5', look: {} })).toEqual(['12.5']);
        const narrow = getCellTextInfo({ value: 12.5, display: '12.5', look: {} }, measuringCanvas(), {
            cellWidth: 25,
            cellHeight: 60,
        });
        expect(narrow?.values.map((word) => word.content)).toEqual(['13']);
        // 1.235 is 35 px, which with its 2 px of padding passes a 36 px cell.
        const padded = getCellTextInfo({ value: 1.23456, display: '1.23456', look: {} }, measuringCanvas(), {
            cellWidth: 36,
            cellHeight: 60,
        });
        expect(padded?.values.map((word) => word.content)).toEqual(['1.23']);
        expect(drawn({ value: 1.23456, display: '1.23456', look: { fa: 'General' } })).toEqual(['1.235']);
        expect(drawn({ value: -1.25, display: '-1.25', look: {} })).toEqual(['-1.25']);
        expect(drawn({ value: -12.25, display: '-12.25', look: {} })).toEqual(['-12.3']);
        expect(drawn({ value: 1.0001, display: '1.0001', look: {} })).toEqual(['1']);
        expect(drawn({ value: 28254.75, display: '28254.75', look: { fa: '0.00' } })).toEqual(['#####']);
    });

    test('a General number whose integer part does not fit shows in E notation, then as #', () => {
        expect(drawn({ value: 123456789, display: '123456789', look: {} })).toEqual(['1E+08']);
        expect(drawn({ value: 123456.5, display: '123456.5', look: {} })).toEqual(['1E+05']);
        expect(drawn({ value: 1.23457e11, display: '1.23457E+11', look: {} })).toEqual(['1E+11']);
        expect(drawn({ value: -123456789, display: '-123456789', look: {} })).toEqual(['#####']);
        expect(drawn({ value: 0.000123, display: '0.000123', look: {} })).toEqual(['1E-04']);
        const wider = (parts: CellTextParts) =>
            getCellTextInfo(parts, measuringCanvas(), { cellWidth: 60, cellHeight: 60 })?.values.map(
                (word) => word.content,
            );
        expect(wider({ value: 123456789, display: '123456789', look: {} })).toEqual(['1.23E+08']);
        expect(wider({ value: 120000000.5, display: '120000000.5', look: {} })).toEqual(['1.2E+08']);
        expect(wider({ value: 0.123456789, display: '0.123456789', look: {} })).toEqual(['0.123457']);
    });

    test('a General number rounds never to a zero that reads as another', () => {
        expect(drawn({ value: 0.00001234, display: '1.234E-05', look: {} })).toEqual(['1E-05']);
        expect(drawn({ value: 0.0004, display: '0.0004', look: {} })).toEqual(['4E-04']);
    });

    test('an error too wide for its cell fills it with #, one that fits draws whole', () => {
        const errorIn = (text: string) =>
            reader(workbookOf({ cells: { A1: { v: text, e: 1 } } }))
                .sheet('s1')
                ?.value(0, 0) ?? null;
        expect(drawn({ value: errorIn('#DIV/0!'), display: '#DIV/0!', look: {} })).toEqual(['#####']);
        expect(drawn({ value: errorIn('#N/A'), display: '#N/A', look: {} })).toEqual(['#N/A']);
    });
});

// Excel's General alignment: a number without its own alignment, typed or as the xlsx import stores one, draws right.
describe('state/modules/text — getCellTextInfo General alignment', () => {
    beforeEach(() => {
        clearMeasureTextCache();
    });

    // The gap left of the text in a 40 px cell: 2 px of padding drawn left, the rest drawn right.
    const leftOf = (parts: CellTextParts) => layout(parts)?.textLeftAll;

    test('a number draws right, text left, and a boolean and an error in the center, unless the look aligns it', () => {
        expect(leftOf({ value: 42, display: '42', look: {} })).toBe(40 - 14 - 2);
        expect(leftOf({ value: 'ab', display: 'ab', look: {} })).toBe(2);
        expect(leftOf({ value: 42, display: '42', look: { ht: 1 } })).toBe(2);
        expect(leftOf({ value: 'ab', display: 'ab', look: { ht: 2 } })).toBe(40 - 14 - 2);
        expect(leftOf({ value: true, display: 'TRUE', look: {} })).toBe(
            layout({ value: 'x', display: 'TRUE', look: { ht: 0 } })?.textLeftAll,
        );
        const error =
            reader(workbookOf({ cells: { A1: { v: '#N/A', e: 1 } } }))
                .sheet('s1')
                ?.value(0, 0) ?? null;
        expect(typeof error).toBe('object');
        expect(leftOf({ value: error, display: '#N/A', look: {} })).toBe(
            layout({ value: 'x', display: '#N/A', look: { ht: 0 } })?.textLeftAll,
        );
        expect(leftOf({ value: true, display: 'TRUE', look: {} })).not.toBe(2);
    });
});

// The fixed glyphs are 8 px above the baseline and 3 below, and a wrapped line is 12 px apart: 2 px of padding at the
// top puts the first baseline at 10.
describe('state/modules/text — vertical placement', () => {
    beforeEach(() => {
        clearMeasureTextCache();
    });

    const firstTop = (parts: CellTextParts, cellHeight: number) =>
        getCellTextInfo(parts, measuringCanvas(), { cellWidth: 40, cellHeight })?.values[0]?.top;
    const text = (look: CellTextParts['look']): CellTextParts => ({ value: 'ab', display: 'ab', look });
    const wrapped = (look: CellTextParts['look']): CellTextParts => ({
        value: 'aaaa bbbb cccc dddd',
        display: 'aaaa bbbb cccc dddd',
        look: { tb: '2', ...look },
    });

    test('a cell without a vertical alignment sits at the bottom, as in xlsx, Excel and Google Sheets', () => {
        expect(firstTop(text({}), 60)).toBe(60 - 2 - 3);
        expect(firstTop(text({ vt: 2 }), 60)).toBe(60 - 2 - 3);
        expect(firstTop(wrapped({}), 60)).toBe(firstTop(wrapped({ vt: 2 }), 60));
    });

    test('a cell aligned to the middle or the top keeps it', () => {
        expect(firstTop(text({ vt: 0 }), 60)).toBe(30 - 5.5 + 8);
        expect(firstTop(text({ vt: 1 }), 60)).toBe(10);
    });

    test('text taller than its cell shows its top, whatever its alignment', () => {
        for (const vt of [undefined, 0, 2]) {
            expect(firstTop(text({ vt }), 10)).toBe(10);
            expect(firstTop(wrapped({ vt }), 20)).toBe(10);
        }
    });

    test('wrapped text taller than its cell shows its first lines', () => {
        const info = getCellTextInfo(wrapped({}), measuringCanvas(), { cellWidth: 40, cellHeight: 20 });
        expect(info?.values.map((word) => word.content.trim())).toEqual(['aaaa', 'bbbb']);
        expect(info?.values.map((word) => word.top)).toEqual([10, 22]);
    });
});

// The size box takes Google's half points, so a cell draws the 10.5 it shows.
test('a cell draws at its half-point size', () => {
    expect(getFontSet({ fs: 10.5 })).toStartWith('normal normal normal 10.5pt ');
});

// An imported size draws at the size the xlsx, HTML and PDF exports write: Excel's, held to its 1 to 409 points.
test("a cell draws at its imported size, held to Excel's range", () => {
    expect(getFontSet({ fs: 409 })).toStartWith('normal normal normal 409pt ');
    expect(getFontSet({ fs: 10.25 })).toStartWith('normal normal normal 10.25pt ');
    expect(getFontSet({ fs: 1e6 })).toStartWith('normal normal normal 409pt ');
    expect(getFontSet({ fs: -5 })).toStartWith('normal normal normal 1pt ');
});

describe('state/modules/text — font sets', () => {
    test('a cell with no font, and the canvas default, draw in Inter', () => {
        expect(getFontSet({})).toBe(`normal normal normal 10pt ${getFontFamily('Inter')}`);
        expect(defaultFont()).toBe(getFontSet({}));
    });

    test("a cell's font is its first family, an index the bundled font at it", () => {
        expect(getFontSet({ ff: 2, bl: 1 })).toBe(`normal normal bold 10pt ${getFontFamily('JetBrains Mono')}`);
        expect(getFontSet({ ff: "'source serif 4', sans-serif", it: 1, fs: 12 })).toBe(
            `italic normal normal 12pt ${getFontFamily('Source Serif 4')}`,
        );
    });

    // A peer writes `ff`. ctx.font ignores a font string it can't parse, so the cell would keep the last cell's font.
    test('a font name that could leave its CSS string draws in the sheet default', () => {
        for (const ff of ['Inter\n;position:fixed', "x';y", 'x;y', 'x\\']) {
            expect(getFontSet({ ff })).toBe(getFontSet({}));
        }
    });
});

// A glyph's ascent and descent are measured from the baseline, so the same text measures differently
// under another baseline. A cache that mixed them up shifted numbers in one row up or down.
describe('state/modules/text — measure cache', () => {
    beforeEach(() => {
        clearMeasureTextCache();
    });

    test('the same text under another baseline is measured again', () => {
        const ctx = measuringCanvas((text, font) =>
            ctx.textBaseline === 'top' ? { width: 14, ascent: 0, descent: 11 } : fixedGlyphs(text, font),
        );

        expect(getMeasureText('22', ctx, defaultFont(), 'top').actualBoundingBoxAscent).toBe(0);
        expect(getMeasureText('22', ctx, defaultFont()).actualBoundingBoxAscent).toBe(8);
    });
});

// Cells beside each other share a baseline: a mark such as ( or , reaches less deep than a g and deeper than an a.
test.each([
    ['middle', 0],
    ['bottom', 2],
])('texts of any depth sit level in %s-aligned cells', (_, vt) => {
    clearMeasureTextCache();
    const canvas = measuringCanvas((text) => ({
        width: text.length * 7,
        ascent: 8,
        descent: /[gjpqy]/.test(text) ? 3 : /[(,]/.test(text) ? 1.2 : 0.1,
    }));
    const top = (text: string) =>
        getCellTextInfo({ value: text, display: text, look: { vt } }, canvas, { cellWidth: 40, cellHeight: 60 })
            ?.values[0]?.top;
    expect([top('('), top('1,2'), top('g')]).toEqual([top('a'), top('a'), top('a')]);
});

// The measure runs for every cell of every frame, so it stays a cache lookup. The grid hears about a slice that
// arrives from the page's font faces, not from the measure.
test('measuring text asks the page fonts for nothing', () => {
    const asked: string[] = [];
    const pageFonts = document.fonts;
    Object.defineProperty(document, 'fonts', {
        configurable: true,
        value: {
            check: () => {
                asked.push('check');
                return false;
            },
            load: async () => {
                asked.push('load');
                return [];
            },
        },
    });
    clearMeasureTextCache();
    getMeasureText('a😀中', measuringCanvas(), getFontSet({ fs: 11 }));
    Object.defineProperty(document, 'fonts', { configurable: true, value: pageFonts });
    expect(asked).toEqual([]);
});

// A rich cell wraps between words, inside a run too, and the runs on one line share its baseline.
describe('state/modules/text — rich text wrap', () => {
    beforeEach(() => {
        clearMeasureTextCache();
    });

    // Glyphs as wide and as tall as the font set's point size says, so two sizes measure apart.
    const sizedCanvas = () =>
        measuringCanvas((text, font) => {
            const size = Number.parseFloat(font.match(/([\d.]+)pt/)?.[1] ?? '10');
            return { width: text.length * size * 0.7, ascent: size, descent: size * 0.25 };
        });

    function lines(runs: { v: string; fs: number }[], cellWidth: number) {
        const display = runs.map(({ v }) => v).join('');
        const info = getCellTextInfo({ value: display, display, look: { tb: '2' }, runs }, sizedCanvas(), {
            cellWidth,
            cellHeight: 200,
        });
        const byLine = new Map<number, { text: string; tops: Set<number> }>();
        for (const word of info?.values ?? []) {
            const line = byLine.get(word.splitIndex ?? 0) ?? { text: '', tops: new Set<number>() };
            line.text += word.content;
            line.tops.add(word.top);
            byLine.set(word.splitIndex ?? 0, line);
        }
        return [...byLine.values()];
    }

    test('one run too wide for the cell breaks at its spaces', () => {
        expect(lines([{ v: 'aa bb cc dd', fs: 10 }], 50).map((line) => line.text.trim())).toEqual(['aa bb', 'cc dd']);
    });

    test('two sizes on one wrapped line share its baseline', () => {
        const wrapped = lines(
            [
                { v: 'aa bb ', fs: 10 },
                { v: 'CC', fs: 20 },
                { v: ' dd ee ff gg', fs: 10 },
            ],
            100,
        );
        expect(wrapped.map((line) => line.text.trim())).toEqual(['aa bb CC dd', 'ee ff gg']);
        for (const line of wrapped) expect(line.tops.size).toBe(1);
    });

    function pieces(runs: { v: string; fs: number }[], tb: string | undefined, cellWidth = 1000) {
        const display = runs.map(({ v }) => v).join('');
        const info = getCellTextInfo({ value: display, display, look: { tb }, runs }, sizedCanvas(), {
            cellWidth,
            cellHeight: 200,
        });
        return info?.values.map((word) => word.content);
    }

    test('the words of one style on a line draw as one piece, so right-to-left text keeps its order', () => {
        expect(pieces([{ v: 'שלום עולם', fs: 10 }], '2')).toEqual(['שלום עולם']);
        expect(pieces([{ v: 'aa bb cc dd', fs: 10 }], '2', 50)).toEqual(['aa bb ', 'cc dd']);
        expect(
            pieces(
                [
                    { v: 'aa ', fs: 10 },
                    { v: 'bb', fs: 20 },
                    { v: ' cc', fs: 10 },
                ],
                '2',
            ),
        ).toEqual(['aa ', 'bb', ' cc']);
    });

    // A run that leaves a key out draws at its default, as the editor and the toolbar read it, so its
    // underline is as thick as its glyphs are large.
    test('a run without a size or a color draws at 10 pt in black', () => {
        const runs = [{ v: 'plain', un: 1 }];
        const parts = { value: 'plain', display: 'plain', look: {}, runs };
        const info = getCellTextInfo(parts, sizedCanvas(), { cellWidth: 1000, cellHeight: 200 });
        const style = info?.values[0]?.style;
        expect(typeof style === 'string' ? style : style?.fontset).toStartWith('normal normal normal 10pt');
        expect(typeof style === 'string' ? undefined : { fc: style?.fc, fs: style?.fs }).toEqual({
            fc: '#000000',
            fs: 10,
        });
    });

    test('a rich cell that does not wrap draws each run as one piece', () => {
        expect(
            pieces(
                [
                    { v: 'aa bb cc', fs: 10 },
                    { v: ' dd', fs: 20 },
                ],
                undefined,
            ),
        ).toEqual(['aa bb cc', ' dd']);
    });

    // A long cell took seconds when every step added up the line from its start again, wrapped or not: sixteen
    // times the words cost that layout 256 times the CPU, and a linear one sixteen. Each turn starts with an empty
    // measure cache, and the rounds lift the short side over the helper's floor.
    test('a long rich cell lays out in linear time, wrapped or not', async () => {
        const layout = (words: number) => ({
            setup: () => {
                clearMeasureTextCache();
                return Array.from({ length: words }, (_, index) => `w${index % 97}`).join(' ');
            },
            run: (v: string) => {
                for (let round = 0; round < 500; round += 1) {
                    for (const tb of ['2', undefined]) {
                        pieces(
                            [
                                { v, fs: 10 },
                                { v: ' end', fs: 20 },
                            ],
                            tb,
                            1e7,
                        );
                    }
                }
            },
        });
        const ratio = await costRatio(layout(2048), layout(128));
        expect(ratio).toBeLessThan(64);
    });
});
