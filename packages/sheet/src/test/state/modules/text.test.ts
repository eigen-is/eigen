// Excel and Google wrap text only: a number too wide for its column stays on one line, as a row of #.

import { beforeEach, describe, expect, test } from 'bun:test';
import { getFontFamily } from '@workspace/lib/constants/fonts';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clearMeasureTextCache, defaultFont, getFontSet, getMeasureText } from '../../../state/modules/fonts';
import type { CellTextParts } from '../../../state/modules/text';
import { getCellTextInfo } from '../../../state/modules/text';
import { reader, workbookOf } from '../../book';

installHappyDom();

type Measure = (text: string, font: string) => { width: number; ascent: number; descent: number };

const fixedGlyphs: Measure = (text) => ({ width: text.length * 7, ascent: 8, descent: 3 });

function measuringCanvas(measure = fixedGlyphs): CanvasRenderingContext2D {
    const canvas = {
        font: '11px Arial',
        textAlign: 'start',
        textBaseline: 'alphabetic',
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
        expect(info?.values.map((word) => word.content)).toEqual(['#####']);
    });

    test('wrapped text in the same column still breaks across lines', () => {
        const info = layout({ value: 'abc defgh ij', display: 'abc defgh ij', look: { tb: '2' } });
        expect(info?.values.length).toBeGreaterThan(1);
    });

    test('a wrapped date stays on one line', () => {
        const info = layout({ value: 45000, display: '2023-03-15', look: { tb: '2' } });
        expect(info?.values.map((word) => word.content)).toEqual(['#####']);
    });

    test('the text drawn is the display, and a cell that shows none lays out nothing', () => {
        const info = layout({ value: 0.5, display: '50%', look: {} });
        expect(info?.values.map((word) => word.content)).toEqual(['50%']);
        expect(layout({ value: '', display: '', look: { tb: '2' } })).toBeNull();
        expect(layout({ value: null, display: '', look: {} })).toBeNull();
    });
});

// Excel paints a number or a date too wide for its cell as a row of #, never cut on one side; text still spills.
describe('state/modules/text — getCellTextInfo number too wide', () => {
    beforeEach(() => {
        clearMeasureTextCache();
    });

    const drawn = (parts: CellTextParts) => layout(parts)?.values.map((word) => word.content);

    test('a date wider than its cell fills the cell with #, inside its padding', () => {
        expect(drawn({ value: 46357, display: '2026-12-01', look: {} })).toEqual(['#####']);
        expect(layout({ value: 46357, display: '2026-12-01', look: {} })?.textLeftAll).toBe(40 - 35 - 2);
    });

    // 35 px of text and its 2 px of padding pass a 36 px cell, whose 32 px inside the padding hold four 7 px #; a
    // 38 px cell draws it whole, as it is cut nowhere.
    test('a number is hashed only where it would be cut, with as many # as fit inside the padding', () => {
        const drawnIn = (cellWidth: number) =>
            getCellTextInfo({ value: 12345, display: '12345', look: {} }, measuringCanvas(), {
                cellWidth,
                cellHeight: 60,
            })?.values.map((word) => word.content);
        expect(drawnIn(36)).toEqual(['####']);
        expect(drawnIn(38)).toEqual(['12345']);
    });

    test('a number that fits, text that does not and a turned number are drawn as they are', () => {
        expect(drawn({ value: 12345, display: '12345', look: {} })).toEqual(['12345']);
        expect(drawn({ value: 'long text', display: 'long text', look: {} })).toEqual(['long text']);
        expect(drawn({ value: 46357, display: '2026-12-01', look: { rt: 45 } })).toEqual(['2026-12-01']);
    });

    test('the overflow scan still reads the width of the number itself', () => {
        const info = getCellTextInfo({ value: 46357, display: '2026-12-01', look: {} }, measuringCanvas(), {});
        expect(info?.textWidthAll).toBe(70);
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
            reader(workbookOf({ cells: { A1: { v: '#DIV/0!', e: 1 } } }))
                .sheet('s1')
                ?.value(0, 0) ?? null;
        expect(typeof error).toBe('object');
        expect(leftOf({ value: error, display: '#DIV/0!', look: {} })).toBe(
            layout({ value: 'x', display: '#DIV/0!', look: { ht: 0 } })?.textLeftAll,
        );
        expect(leftOf({ value: true, display: 'TRUE', look: {} })).not.toBe(2);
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

        ctx.textBaseline = 'top';
        expect(getMeasureText('22', ctx).actualBoundingBoxAscent).toBe(0);
        ctx.textBaseline = 'alphabetic';
        expect(getMeasureText('22', ctx).actualBoundingBoxAscent).toBe(8);
    });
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
