// A cell whose number format names a color, or none for its value, and the color its text has. The grid's paint test and
// the API's export test read the same table, as both draw a workbook alike.

import type { CellAttrs, Scalar } from '@workspace/lib/sheets/ops';
import type { SheetSpec } from './book';

const TWO_COLORS = '[Blue]0;[Red]-0';

function colored(value: Scalar, look: CellAttrs, records?: SheetSpec['records']): SheetSpec {
    return { cells: { A1: value }, looks: [['A1', look]], records };
}

// A rule over A1 with a text color of its own, which any number over 1 meets.
const RULE_COLOR: SheetSpec['records'] = {
    conditionalFormat: {
        f: {
            type: 'default',
            ranges: [[0, 0, 0, 0]],
            order: 'a0',
            look: { fc: '#0000aa' },
            conditionName: 'greaterThan',
            conditionValue: [1],
        },
    },
};

export const FORMAT_COLORS: readonly (readonly [name: string, spec: SheetSpec, color: string])[] = [
    ["a negative number has its section's color", colored(-5, { fa: TWO_COLORS }), '#ff0000'],
    ["a positive number has its section's color", colored(5, { fa: TWO_COLORS }), '#0000ff'],
    ["a section without a color leaves the cell's own", colored(-5, { fa: '[Red]0;-0', fc: '#00aa00' }), '#00aa00'],
    ["the format's color wins over the cell's own", colored(5, { fa: '[Red]0', fc: '#00aa00' }), '#ff0000'],
    ["the format's color wins over a rule's", colored(5, { fa: '[Red]0' }, RULE_COLOR), '#ff0000'],
    ['a text that spills has it too', colored('a text wider than its cell', { fa: '0;0;0;[Red]@' }), '#ff0000'],
];
