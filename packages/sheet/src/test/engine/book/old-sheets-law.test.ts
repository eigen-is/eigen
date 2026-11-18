import { describe, expect, test } from 'bun:test';
import { Refusal } from '@workspace/lib/sheets/refusal';
import { cellsOf } from '../../../engine/book/handle';
import { bookContentOf } from '../../../engine/book/old-sheets';
import { Workbook } from '../../../engine/book/workbook';
import { replaySheetsOps, withMaterializedData } from '../../../engine/replay-ops';
import { peerState } from './peer-states';

const SEEDS = Number(process.env['PEER_LAW_SEEDS'] ?? 2000);
// What one small state may take, its replay and its book. A hang never reaches the check, so the run's own timeout
// is the other half of the bound.
const STATE_MS = 1000;

describe('engine/book/old-sheets law', () => {
    test(`what ${SEEDS} random peer states hold loads as a book or is refused, never a throw`, () => {
        for (let seed = 1; seed <= SEEDS; seed += 1) {
            const { sheets, batches } = peerState(seed);
            const start = performance.now();
            const replayed = replaySheetsOps(sheets, batches, () => {}).map(withMaterializedData);
            try {
                const book = cellsOf(new Workbook(bookContentOf(replayed)));
                for (const sheet of book.sheets()) [...sheet.values([0, 0, 9, 9])];
            } catch (error) {
                expect({ seed, error: error instanceof Refusal ? 'refused' : String(error) }).toEqual({
                    seed,
                    error: 'refused',
                });
            }
            expect({ seed, slow: performance.now() - start > STATE_MS }).toEqual({ seed, slow: false });
        }
    });
});
