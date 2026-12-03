// The functions Insert function and the formula editor offer are the ones the engine computes: each offered name
// computes to something other than #NAME?, and every function the engine computes is offered, help text or not,
// in the order of its name.
// Each sits under a tab of the dialog, which filters on `t` with `===`, and no tab is empty.

import { describe, expect, test } from 'bun:test';
import { FUNCTION_ARITY } from '@workspace/formula/names';
import { FUNCTION_CATEGORIES, FUNCTION_LIST, FUNCTIONS_BY_NAME } from '../../../state/modules/function-list';
import { workbookOf } from '../../book';

const OFFERED = FUNCTION_LIST.map((fn) => fn.n);

describe('FUNCTION_LIST', () => {
    test('every offered name computes to something other than #NAME?, and an unknown one does not', () => {
        const names = [...OFFERED, 'NOSUCH'];
        const book = workbookOf({ cells: Object.fromEntries(names.map((name, at) => [`A${at + 1}`, `=${name}()`])) });
        const unknown = names.filter((_, at) => {
            const value = book.engine.valueOf('s1', at, 0);
            return typeof value === 'object' && value?.text === '#NAME?';
        });
        expect(unknown).toEqual(['NOSUCH']);
    });

    test('offers every function the engine computes, once, in the order of its name', () => {
        expect(OFFERED).toEqual([...FUNCTION_ARITY.keys()]);
    });

    test('a function with no help text is offered by its name under Other', () => {
        expect(FUNCTIONS_BY_NAME.get('ISREF')).toEqual({ n: 'ISREF', t: -1, d: '', a: '', p: [] });
    });

    test('a function with help text carries it', () => {
        expect(FUNCTIONS_BY_NAME.get('SUMIF')?.a).toBe('A conditional sum across a range.');
    });

    test('every entry sits under a tab, and every tab lists a function', () => {
        const tabs = FUNCTION_CATEGORIES.map((c) => c.id);
        expect([...new Set(FUNCTION_LIST.map((fn) => fn.t))].filter((t) => !tabs.includes(t))).toEqual([]);
        expect(tabs.filter((id) => !FUNCTION_LIST.some((fn) => fn.t === id))).toEqual([]);
    });

    test('the information functions have a tab of their own', () => {
        const information = FUNCTION_CATEGORIES.find((c) => c.name === 'Information');
        expect(FUNCTION_LIST.filter((fn) => fn.t === information?.id).map((fn) => fn.n)).toContain('ISBLANK');
    });

    // The engine's registry says how many arguments a function takes, so the hint marks the rest optional, and the ones
    // after the required of a function with no last argument repeatable.
    test("the hint's optional and repeatable marks follow the engine's arity", () => {
        const marks = (name: string) =>
            FUNCTIONS_BY_NAME.get(name)?.p.map((p) => `${p.name}${p.optional ? '?' : ''}${p.repeats ? '...' : ''}`);
        expect(marks('SUM')).toEqual(['value1', 'value2?...']);
        expect(marks('LEFT')).toEqual(['string', 'number_of_characters?']);
        expect(marks('CONCAT')).toEqual(['value1', 'value2?...']);
        expect(marks('AVERAGEIFS')).toEqual(['average_range', 'criteria_range1', 'criterion1', 'criteria_range2?...']);
        expect(marks('INDEX')).toEqual(['reference', 'row', 'column?']);
        expect(marks('FILTER')).toEqual(['array', 'include', 'if_empty?']);
        expect(marks('TREND')).toEqual(['known_y', 'known_x?', 'new_x?', 'b?']);
    });
});
