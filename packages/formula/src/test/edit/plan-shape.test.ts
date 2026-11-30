import { describe, expect, spyOn, test } from 'bun:test';
import * as transform from '../../edit/transform';
import { Engine } from '../../index';
import { source } from '../store/support';

// A column filled down 2,000 rows with a formula that reads the row above, then a row inserted after every second row
// of it: the fill stands in a thousand blocks of two shapes, as a host below an inserted row reads two rows up.
function cutFill(): Engine {
    const engine = new Engine([source('s', [])], 0, 0, false);
    engine.fillFormula('s', 0, 0, 1999, 0, '=R[-1]C+1', null);
    const spans: [number, number][] = [];
    for (let row = 2; row < 3000; row += 3) spans.push([row, row]);
    engine.editLines({ sheet: 's', rows: true, insert: true, spans });
    while (engine.recalc(Number.MAX_SAFE_INTEGER).stopped);
    return engine;
}

describe('a line edit plans a shape once over all its blocks', () => {
    test('a delete under a fill cut into a thousand blocks plans each shape once', () => {
        const engine = cutFill();
        const planned = spyOn(transform, 'hostClasses');
        engine.editLines({ sheet: 's', rows: true, insert: false, spans: [[5000, 5000]] });
        expect(planned).toHaveBeenCalledTimes(2);
        planned.mockRestore();
    });

    test('the blocks of one shape in two columns are planned apart', () => {
        const engine = new Engine([source('s', [])], 0, 0, false);
        engine.fillFormula('s', 0, 0, 9, 0, '=R[-1]C+1', null);
        engine.fillFormula('s', 0, 1, 9, 1, '=R[-1]C+1', null);
        engine.setValue('s', 4, 1, 7);
        const planned = spyOn(transform, 'hostClasses');
        engine.editLines({ sheet: 's', rows: true, insert: true, spans: [[2, 2]] });
        // One plan for the fill of the first column, and its two blocks of the second column as one.
        expect(planned.mock.calls.map((call) => call[4])).toEqual([
            [0, 9],
            [0, 3, 5, 9],
        ]);
        planned.mockRestore();
    });
});
