import { describe, expect, test } from 'bun:test';
import { encodeSheetsSnapshot, sheetsOpLog, writeSheetsSnapshot } from '@workspace/lib/sheets';
import { Refusal } from '@workspace/lib/sheets/refusal';
import * as Y from 'yjs';
import { peerState } from '../../../../../packages/sheet/src/test/engine/book/peer-states';
import { readSheetsFromDoc, sheetsBook } from '../../lib/document/sheets';
import { renderEigensheetsExport } from '../../lib/export/sheets/transform';
import { renderEigensheetsPreviewBody } from '../../lib/preview/eigensheets-render';
import { extractCollabText } from '../../lib/search/extract-render';

const SEEDS = Number(process.env['PEER_LAW_SEEDS'] ?? 2000);
// What one small state's four readers may take together, where a merge down to the grid's last row costs the HTML
// about 2 s. A hang never reaches the check, so the run's own timeout is the other half of the bound.
const STATE_MS = 5000;
const noMedia = async () => [];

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
            expect({ seed, failures, slow: performance.now() - start > STATE_MS }).toEqual({
                seed,
                failures: [],
                slow: false,
            });
            read += 1;
        }
        expect(read).toBeGreaterThan(SEEDS / 2);
    }, 600_000);
});
