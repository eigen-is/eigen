import { describe, expect, test } from 'bun:test';
import type { News, Tell } from '../../index';
import { Engine, NA, Telling } from '../../index';

// `give` hands a host copies of a column's rows for a copy of the values kept elsewhere, and tells it the text behind
// each id the copies name, once: a text, a formula's shape and an error travel as ids, the texts as one string.

const ALL = Number.POSITIVE_INFINITY;

const engineOf = (cells: [row: number, column: number, value: number | string | boolean | typeof NA][] = []) =>
    new Engine(
        [
            {
                id: 's',
                name: 'S',
                cells: (cell) => {
                    for (const [row, column, value] of cells) cell(row, column, value, null);
                },
            },
        ],
        1,
        1,
        true,
    );

// The texts of a tell, by id.
const told = (tells: readonly Tell[]) =>
    tells.flatMap(({ ids, ends, text }) =>
        [...ids].map((id, at) => [id, text.slice(at === 0 ? 0 : ends[at - 1], ends[at])]),
    );

describe('Engine.give', () => {
    test('copies the rows asked, cut at the column end, with the rows the column holds', () => {
        const engine = engineOf([
            [0, 0, 1.5],
            [1, 0, true],
            [2, 0, false],
            [4, 0, 7],
        ]);
        const telling = new Telling();
        const given = engine.give('s', 0, 1, 99, telling);
        expect(given.length).toBe(5);
        expect([...given.kind]).toEqual([2, 2, 0, 1]);
        // TRUE is 1 and FALSE 0 where a number holds its own value.
        expect([...given.num]).toEqual([1, 0, 0, 7]);
        expect([...given.shape]).toEqual([0, 0, 0, 0]);
        expect(engine.give('s', 0, 0, 0, telling).num[0]).toBe(1.5);
    });

    test('a copy is the host own: writing the engine after it leaves the copy as it was', () => {
        const engine = engineOf([[0, 0, 1]]);
        const given = engine.give('s', 0, 0, 0, new Telling());
        engine.setValue('s', 0, 0, 2);
        expect(given.num[0]).toBe(1);
    });

    test('rows below the column end, and a column that holds nothing, give no row and the true length', () => {
        const engine = engineOf([[2, 0, 1]]);
        const telling = new Telling();
        expect(engine.give('s', 0, 3, 10, telling)).toEqual({
            kind: new Uint8Array(0),
            num: new Float64Array(0),
            shape: new Int32Array(0),
            length: 3,
        });
        expect(engine.give('s', 5, 0, 10, telling).length).toBe(0);
        expect(() => engine.give('none', 0, 0, 0, telling)).toThrow('No sheet none');
    });

    test('a text travels as its id, told once as one string with every other text of the take', () => {
        const engine = engineOf([
            [0, 0, 'alpha'],
            [1, 0, 'be'],
            [2, 0, 'alpha'],
            [3, 0, ''],
        ]);
        const telling = new Telling();
        const given = engine.give('s', 0, 0, 3, telling);
        expect([...given.kind]).toEqual([3, 3, 3, 3]);
        expect(given.num[0]).toBe(given.num[2]);
        const news = telling.take();
        expect(news.texts).toHaveLength(1);
        expect(news.texts[0].text).toBe('alphabe');
        expect(told(news.texts)).toEqual([
            [given.num[0], 'alpha'],
            [given.num[1], 'be'],
            [given.num[3], ''],
        ]);
        // Told already: a second give of the same cells tells nothing.
        engine.give('s', 0, 0, 3, telling);
        const empty: News = { texts: [], shapes: [], kept: [], errors: [] };
        expect(telling.take()).toEqual(empty);
    });

    test('an id that goes to another text, as after a sweep, is told again, and the last telling of a take wins', () => {
        const telling = new Telling();
        telling.text(3, 'a');
        telling.shape(2, '=1', true);
        telling.take();
        telling.text(3, 'a');
        telling.text(3, 'b');
        telling.text(3, 'c');
        telling.shape(2, '=2', false);
        const news = telling.take();
        expect(told(news.texts)).toEqual([
            [3, 'b'],
            [3, 'c'],
        ]);
        expect(told(news.shapes)).toEqual([[2, '=2']]);
        expect(news.kept).toEqual([]);
    });

    test('a formula travels as its shape id with its stored text, a kept one named, and an error as its code', () => {
        const engine = engineOf([[0, 0, 4]]);
        engine.setFormula('s', 0, 1, '=RC[-1]*2');
        engine.setFormula('s', 1, 1, '=RC[-1]*2');
        engine.setFormula('s', 2, 1, "='[b.xlsx]S'!R1C1", 9);
        engine.setFormula('s', 3, 1, '=1/0');
        engine.setValue('s', 4, 1, NA);
        engine.recalc(ALL);
        const telling = new Telling();
        const given = engine.give('s', 1, 0, 9, telling);
        expect([...given.kind]).toEqual([1, 1, 1, 4, 4]);
        expect(given.shape[0]).toBe(given.shape[1]);
        expect([given.num[0], given.num[1], given.num[2]]).toEqual([8, 0, 9]);
        const news = telling.take();
        expect(told(news.shapes)).toEqual([
            [given.shape[0], '=RC[-1]*2'],
            [given.shape[2], "='[b.xlsx]S'!R1C1"],
            [given.shape[3], '=1/0'],
        ]);
        expect(news.kept).toEqual([given.shape[2]]);
        expect(news.errors).toEqual([
            [given.num[3], '#DIV/0!'],
            [given.num[4], '#N/A'],
        ]);
    });

    test('a formula still to compute is given with the value it holds and its flag', () => {
        const engine = engineOf([[0, 0, 4]]);
        engine.setFormula('s', 0, 1, '=RC[-1]*2');
        const before = engine.give('s', 1, 0, 0, new Telling());
        expect(before.kind[0] & 15).toBe(0);
        expect(before.kind[0]).toBeGreaterThan(63);
        engine.recalc(ALL);
        expect([...engine.give('s', 1, 0, 0, new Telling()).kind]).toEqual([1]);
    });
});
