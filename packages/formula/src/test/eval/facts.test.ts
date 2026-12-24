import { describe, expect, test } from 'bun:test';
import { staysFixed } from '../../eval/facts';
import { FUNCTIONS } from '../../functions/library';
import { Engine } from '../../index';
import { parseStored } from '../../text/parser';
import { stored } from '../recalc/support';
import { source } from '../store/support';

// A formula that stays fixed keeps the value it is loaded with whatever cell is edited, and a host says so of an
// imported one. Each formula sits in B1 beside a value of its own, and the engine is asked whether it still holds it.

const SAVED = 'saved';

// The workbook as an import leaves it: computed once, stored, opened again as computed, then edited.
function afterAnEdit(formula: string) {
    const imported = new Engine(
        [
            source('s', [
                [0, 0, 1],
                [0, 1, SAVED, formula],
            ]),
        ],
        0,
        0,
        false,
    );
    imported.recalc();
    const opened = new Engine([{ id: 's', name: 's', cells: (cell) => imported.cells('s', cell) }], 0, 0, true);
    opened.setClock(1, 1);
    opened.setValue('s', 0, 0, 2);
    opened.recalc();
    return opened.valueOf('s', 0, 1);
}

describe('a formula stays fixed when no edit can compute it', () => {
    test.each([
        // A span of sheets and another workbook, by a reference or a name, whatever else the formula reads.
        ['=SUM(Jan:Mar!A1)', true],
        ['=[1]Sheet1!A1*A1', true],
        ['=[1]Sheet1!A1+NOW()', true],
        ['=[1]Prices!Cost*2', true],
        // A function or a name this build lacks, over nothing that can change.
        ['=IFERROR(__xludf.DUMMYFUNCTION("QUERY(A1:A3,""select A"")"),2)', true],
        ['=WEBSERVICE("https://example.com")', true],
        ['=NOSUCHNAME*2', true],
        ['=NOSUCH(1)', true],
        // The same over something that can: an edit reaches the cell, which then says #NAME?.
        ['=NOSUCH(A1)', false],
        ['=NOSUCH(1)+SUM(A:A)', false],
        ['=NOSUCH(NOW())', false],
        ['=NOSUCH(SHEETS())', false],
        ['=NOSUCH(INDIRECT("A1"))', false],
        // A formula this build computes, and one it can't read.
        ['=A1*2', false],
        ['=1+1', false],
        ['=1+', false],
    ])('%s: %p', (formula, fixed) => {
        const key = stored(formula, 'B1');
        const tree = parseStored(key);
        expect(!('reason' in tree) && staysFixed(tree, FUNCTIONS)).toBe(fixed);
        expect(afterAnEdit(key) === SAVED).toBe(fixed);
    });
});
