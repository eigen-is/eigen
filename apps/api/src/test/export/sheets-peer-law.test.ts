import { describe, expect, test } from 'bun:test';
import type { Op } from '@workspace/lib/sheets';
import { encodeSheetsSnapshot, isOpBatch, sheetsOpLog, writeSheetsSnapshot } from '@workspace/lib/sheets';
import { Refusal } from '@workspace/lib/sheets/refusal';
import { costRatio } from '@workspace/lib/test/cost-ratio';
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

// A random state has no honest twin to compare its cost with: the run's timeout bounds the states together, and the
// second test the costly shapes a peer can store, each against a state of as much that is no such shape.
const SEEDS = Number(process.env['PEER_LAW_SEEDS'] ?? 2000);
const noMedia = async () => [];

// A document of the first peer state's sheets with one op in its log.
function docOf(op: Op): Y.Doc {
    const doc = new Y.Doc();
    writeSheetsSnapshot(doc, encodeSheetsSnapshot(peerState(1).sheets, { computed: true }));
    sheetsOpLog(doc).push([[op]]);
    return doc;
}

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
            writeSheetsSnapshot(doc, encodeSheetsSnapshot(sheets, { computed: true }));
            sheetsOpLog(doc).push(batches);
            try {
                sheetsBook(readSheetsFromDoc(doc, { recalc: false }).sheets);
            } catch (error) {
                expect({ seed, refused: error instanceof Refusal }).toEqual({ seed, refused: true });
                continue;
            }
            expect({ seed, failures: await readAll(doc) }).toEqual({ seed, failures: [] });
            read += 1;
        }
        expect(read).toBeGreaterThan(SEEDS / 2);
    }, 600_000);

    // Overlapping merges are an edge case the readers draw as stored, and a wide null matrix costs only what it holds.
    test('8,000 small merges under 8,000 whole-grid ones, and a wide row over 20,000 null rows, as peer ops, read at the cost of a plain state', async () => {
        const apart: Record<string, unknown> = {};
        for (let i = 0; i < 16000; i += 1) apart[`a${i}`] = { r: i * 3, c: (i * 7) % 16000, rs: 1, cs: 1 };
        const held = [Array.from({ length: 16384 }, (_, column) => ({ v: column })), ...Array(20000).fill(null)];
        const states: [string, Op, Op][] = [
            [
                'merges',
                { op: 'replace', id: 's0', path: ['config', 'merge'], value: overlappingMerges(8000) },
                { op: 'replace', id: 's0', path: ['config', 'merge'], value: apart },
            ],
            [
                'matrix',
                { op: 'replace', id: 's0', path: ['data'], value: wideMatrix(20000) },
                { op: 'replace', id: 's0', path: ['data'], value: held },
            ],
        ];
        for (const [state, op, plain] of states) {
            expect(isOpBatch([op])).toBe(true);
            const read = { setup: () => docOf(op), run: readAll };
            expect({ state, failures: await readAll(docOf(op)) }).toEqual({ state, failures: [] });
            const ratio = await costRatio(read, { setup: () => docOf(plain), run: readAll });
            expect({ state, costly: ratio > 1 }).toEqual({ state, costly: false });
        }
    }, 600_000);
});
