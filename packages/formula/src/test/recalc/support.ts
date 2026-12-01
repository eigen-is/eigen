import type { Entry } from '../../eval/signature';
import { FUNCTIONS } from '../../functions/library';
import type { EditResult, Literal, SheetSource } from '../../index';
import { Engine } from '../../index';
import { Recalc } from '../../recalc/recalc';
import { SETTLED } from '../../store/column';
import { Workbook } from '../../store/workbook';
import { parseA1, printStored, sheetFinder } from '../../text';

export type Cells = Readonly<Record<string, Literal>>;

const NAMES: Readonly<Record<string, string>> = { s1: 'Sheet1', s2: 'Sheet2', data: 'Data' };
const findSheet = sheetFinder(Object.entries(NAMES).map(([id, name]) => ({ id, name })));

// "N1" → [row, column], both from 0.
export function at(label: string): [number, number] {
    const letters = label.replace(/\d+/, '');
    let column = 0;
    for (const letter of letters) column = column * 26 + letter.charCodeAt(0) - 64;
    return [Number(label.slice(letters.length)) - 1, column - 1];
}

// The stored text a formula typed at a cell becomes.
export function stored(formula: string, host: string): string {
    const [row, column] = at(host);
    const tree = parseA1(formula, row, column, findSheet);
    return 'reason' in tree ? `=${formula}` : printStored(tree);
}

function source(id: string, cells: Cells): SheetSource {
    return {
        id,
        name: NAMES[id] ?? id,
        cells: (cell) => {
            for (const [label, input] of Object.entries(cells)) {
                const [row, column] = at(label);
                if (typeof input === 'string' && input.startsWith('=')) cell(row, column, null, stored(input, label));
                else cell(row, column, input, null);
            }
        },
    };
}

// An engine over sheets of typed cells: a text that starts with = is a formula that was never computed.
export function engineOf(sheets: Readonly<Record<string, Cells>>): Engine {
    return new Engine(
        Object.entries(sheets).map(([id, cells]) => source(id, cells)),
        0,
        0,
        false,
    );
}

// Whether a cell holds a formula that is still to be computed.
export function pendingAt(engine: Engine, sheet: string, row: number, column: number): boolean {
    const cells = engine['workbook'].known(sheet).columns[column];
    return cells !== undefined && row < cells.length && cells.kind[row] > SETTLED;
}

export function valueAt(engine: Engine, label: string, sheet = 's1') {
    const [row, column] = at(label);
    return engine.valueOf(sheet, row, column);
}

// The value of one formula typed at `host` on a sheet that holds `cells`.
export function evaluate(formula: string, cells: Cells = {}, host = 'N1') {
    const engine = engineOf({ s1: { ...cells, [host]: formula }, s2: { D3: 300 } });
    engine.recalc();
    return valueAt(engine, host);
}

// The values at `hosts` after a recalc of `cells` whose functions are those of this build and `rows`: for what
// no function of this build does yet.
export function valuesWith(rows: readonly Entry[], cells: Cells, hosts: readonly string[]) {
    const workbook = new Workbook([source('s1', cells)], false);
    const functions = new Map([...FUNCTIONS, ...rows.map((entry) => [entry.name, entry] as const)]);
    new Recalc(workbook, functions, 0, 0, false).pass(null);
    return hosts.map((host) => workbook.value(workbook.sheets[0].columns[at(host)[1]], at(host)[0]));
}

export function evaluateWith(rows: readonly Entry[], formula: string, cells: Cells = {}, host = 'N1') {
    return valuesWith(rows, { ...cells, [host]: formula }, [host])[0];
}

// One sheet added through the list a host adds the sheets of one op with, and its result.
export function addSheet(engine: Engine, source: SheetSource, place: number): EditResult {
    const results: EditResult[] = [];
    engine.addSheets([source], place, results);
    const [result] = results;
    if (!result) throw new Error('No sheet was added');
    return result;
}
