import { describe, expect, test } from 'bun:test';
import type { Op } from '@workspace/lib/sheets';
import { encodeSheetsSnapshot, isOpBatch, sheetsOpLog, writeSheetsSnapshot } from '@workspace/lib/sheets';
import { Refusal } from '@workspace/lib/sheets/refusal';
import * as Y from 'yjs';
import {
    overlappingMerges,
    peerState,
    wideMatrix,
} from '../../../../../packages/sheet/src/test/engine/book/peer-states';
import { readSheetsFromDoc, sheetsBook } from '../../lib/document/sheets';
import { renderEigensheetsExport } from '../../lib/export/sheets/transform';
import { renderEigensheetsPreviewBody } from '../../lib/preview/eigensheets-render';
import { extractCollabText } from '../../lib/search/extract-render';

const SEEDS = Number(process.env['PEER_LAW_SEEDS'] ?? 2000);
// What one small state's four readers may take together: the slowest legal state takes about 3 s alone and twice that
// under `bun run check`. A hang never reaches the check, so the run's own timeout is the other half of the bound.
const STATE_MS = 10_000;
const noMedia = async () => [];

// The four readers of one document, each failure named.
async function readAll(doc: Y.Doc): Promise<string[]> {
    const failures: string[] = [];
    const readers: [string, () => Promise<unknown>][] = [
        ['html', () => renderEigensheetsExport(doc, 'html', 'Book', noMedia)],
        ['xlsx', () => renderEigensheetsExport(doc, 'xlsx', 'Book', noMedia)],
        ['preview', async () => renderEigensheetsPreviewBody(doc, new Map())],
        ['search', () => extractCollabText('eigensheets', doc)],
    ];
    for (const [name, reader] of readers) {
        try {
            await reader();
        } catch (error) {
            failures.push(`${name}: ${String(error)}`);
        }
    }
    return failures;
}

describe('export/sheets peer law', () => {
    test(`the HTML, the preview, the search text and the xlsx of ${SEEDS} random peer states finish`, async () => {
        let read = 0;
        for (let seed = 1; seed <= SEEDS; seed += 1) {
            const { sheets, batches } = peerState(seed);
            const doc = new Y.Doc();
            writeSheetsSnapshot(doc, encodeSheetsSnapshot(sheets, { computed: true }), null);
            sheetsOpLog(doc).push(batches);
            try {
                sheetsBook(readSheetsFromDoc(doc, { recalc: false }).sheets);
            } catch (error) {
                expect({ seed, refused: error instanceof Refusal }).toEqual({ seed, refused: true });
                continue;
            }
            const start = performance.now();
            const failures = await readAll(doc);
            expect({ seed, failures, slow: performance.now() - start > STATE_MS }).toEqual({
                seed,
                failures: [],
                slow: false,
            });
            read += 1;
        }
        expect(read).toBeGreaterThan(SEEDS / 2);
    }, 600_000);

    // Overlapping merges are an edge case the readers draw as stored, and a wide null matrix costs only what it holds.
    test('8,000 small merges under 8,000 whole-grid ones, and a wide row over 20,000 null rows, as peer ops, read in time', async () => {
        const states: [string, Op][] = [
            ['merges', { op: 'replace', id: 's0', path: ['config', 'merge'], value: overlappingMerges(8000) }],
            ['matrix', { op: 'replace', id: 's0', path: ['data'], value: wideMatrix(20000) }],
        ];
        for (const [state, op] of states) {
            expect(isOpBatch([op])).toBe(true);
            const doc = new Y.Doc();
            writeSheetsSnapshot(doc, encodeSheetsSnapshot(peerState(1).sheets, { computed: true }), null);
            sheetsOpLog(doc).push([[op]]);
            const start = performance.now();
            const failures = await readAll(doc);
            expect({ state, failures, slow: performance.now() - start > STATE_MS }).toEqual({
                state,
                failures: [],
                slow: false,
            });
        }
    }, 600_000);
});
