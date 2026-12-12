import { expect, test } from 'bun:test';
import { COLLAB_ACCESS_LOST_CLOSE } from '@workspace/lib/constants/collab';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { SheetContent } from '@workspace/lib/sheets/ops';
import { readBatch } from '@workspace/lib/sheets/ops-validate';
import { batchLog, writeBookSnapshot } from '@workspace/lib/sheets/yjs-state';
import { DRIVE_TYPE_DOC, DRIVE_TYPE_SHEETS, DRIVE_TYPE_SLIDES } from '@workspace/lib/types/drive';
import { writeFrameInDoc } from '@workspace/lib/vector/write-vector';
import * as Y from 'yjs';
import type { DocBelief } from '../documents';
import {
    compareDocument,
    DOCUMENT_TYPES,
    markersIn,
    REVOKED_CLOSE_MS,
    readDocument,
    revokedClose,
    sheetsBatch,
    uncertainOf,
    writeMarker,
} from '../documents';
import { isTolerated } from '../harness';

function belief(type: DocBelief['type']): DocBelief {
    const at = { ownerId: 'o', mountId: 'm', pathId: 'p' };
    return { key: `team ${type}`, type, at, s3: true, writers: [0, 1], owner: 0, frameId: 'fr-1', markers: {} };
}

function blank(type: DocBelief['type']): Y.Doc {
    const doc = new Y.Doc();
    if (type === 'vector' || type === 'slides') writeFrameInDoc(doc, { id: 'fr-1', index: 'a0' });
    return doc;
}

const found = (b: DocBelief, doc: Y.Doc) => markersIn(readDocument(b.type, doc));

// A workbook of one sheet whose cell A2 holds `text`, as the server's fold encodes it.
function snapshot(g: number, id: string, text: string): string {
    const sheet: SheetContent = {
        id,
        fields: { name: 'Sheet1', order: 'a0' },
        cells: [[0, 1, text]],
        looks: [],
        bands: [],
        rows: [],
        columns: [],
        records: {},
    };
    return encodeBook({ g, now: 0, seed: 0, computed: true, formulas: [], sheets: [sheet] });
}

test('each type writes a marker through its own writer, and its reader finds it', () => {
    for (const type of DOCUMENT_TYPES) {
        const b = belief(type);
        const doc = blank(type);
        writeMarker(b, doc, 'dm0x1', 1);
        writeMarker(b, doc, 'dm1x2', 2);
        writeMarker(b, doc, 'cnry0123456789abcdef', 3);
        expect([type, ...found(b, doc)]).toEqual([type, 'dm0x1', 'dm1x2', 'cnry0123456789abcdef']);
        const copy = new Y.Doc();
        Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
        expect([type, ...found(b, copy)]).toEqual([type, 'dm0x1', 'dm1x2', 'cnry0123456789abcdef']);
    }
});

test("lib's writers and y-tiptap build their types on the soak's one Yjs", () => {
    const doc = blank(DRIVE_TYPE_SLIDES);
    writeMarker(belief(DRIVE_TYPE_SLIDES), doc, 'dm0x1', 1);
    expect([...doc.getMap('elements').values()].every((element) => element instanceof Y.Map)).toBe(true);
    const text = new Y.Doc();
    writeMarker(belief(DRIVE_TYPE_DOC), text, 'dm0x2', 2);
    expect(text.getXmlFragment('default').get(0)).toBeInstanceOf(Y.XmlElement);
});

test('loading the domain warns of no second Yjs', async () => {
    const child = Bun.spawn(['bun', '-e', "await import('./documents.ts'); await import('./collab.ts')"], {
        cwd: `${import.meta.dir}/..`,
        stderr: 'pipe',
        stdout: 'pipe',
    });
    const [out, err, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
    ]);
    expect({ code, out, err }).toEqual({ code: 0, out: '', err: '' });
});

test('a Docs marker appends a paragraph and leaves the ones before it as they were', () => {
    const b = belief(DRIVE_TYPE_DOC);
    const doc = new Y.Doc();
    writeMarker(b, doc, 'dm0x1', 1);
    const first = doc.getXmlFragment('default').get(0);
    writeMarker(b, doc, 'dm0x2', 2);
    expect(doc.getXmlFragment('default').get(0)).toBe(first);
    expect(doc.getXmlFragment('default').length).toBe(2);
});

test('a Sheets marker is one input batch on the workbook generation and first sheet, which readBatch accepts', () => {
    const doc = new Y.Doc();
    const onBlank = JSON.parse(sheetsBatch(doc, 'dm0x7', 7));
    expect(onBlank.g).toBe(0);
    expect(onBlank.ops).toEqual([{ kind: 'input', sheet: 'sheet-1', cells: [[7, 0, { v: 'dm0x7' }]] }]);
    expect(writeBookSnapshot(doc, snapshot(3, 's-9', 'dm2x5'), undefined, null)).toBe(true);
    const text = sheetsBatch(doc, 'dm0x8', 8);
    expect(readBatch(text)).not.toBeNull();
    expect(JSON.parse(text)).toMatchObject({ g: 3, ops: [{ sheet: 's-9' }] });
});

test('a folded snapshot is read without the log', () => {
    const b = belief(DRIVE_TYPE_SHEETS);
    const doc = new Y.Doc();
    writeMarker(b, doc, 'dm0x1', 1);
    expect(batchLog(doc).length).toBe(1);
    expect([...markersIn(readDocument(b.type, doc, true))]).toEqual([]);
    expect(writeBookSnapshot(doc, snapshot(0, 'sheet-1', 'dm0x1'), undefined, batchLog(doc).toArray())).toBe(true);
    expect([...markersIn(readDocument(b.type, doc, true))]).toEqual(['dm0x1']);
});

test('an acknowledged marker missing is a LOST_EDIT, an uncertain one is tolerated either way', () => {
    const b = belief(DRIVE_TYPE_SHEETS);
    b.markers = { dm0x1: { by: 0, acked: true }, dm1x2: { by: 1, acked: false } };
    expect(compareDocument(b, new Set(['dm0x1']), 'fresh tab')).toEqual([]);
    expect(compareDocument(b, new Set(['dm0x1', 'dm1x2']), 'fresh tab')).toEqual([]);
    expect(compareDocument(b, new Set(), 'stored state')).toEqual([
        { what: 'LOST_EDIT', detail: 'team sheets stored state: dm0x1 by u0 acknowledged, missing' },
    ]);
    expect(compareDocument(b, new Set(['dm0x1', 'dm5x9']), 'fresh tab').map((p) => p.what)).toEqual([
        'document markers',
    ]);
    const uncertain = uncertainOf(b);
    expect(uncertain).toEqual([{ what: 'uncertain', detail: 'team sheets dm1x2' }]);
    expect(uncertain.every(isTolerated)).toBe(true);
});

test("an ex-grantee's open tab must close as access lost within the keepalive and its slack of the revoke", () => {
    expect(revokedClose({ code: COLLAB_ACCESS_LOST_CLOSE, at: 1000 }, 1000)).toBeNull();
    expect(revokedClose({ code: COLLAB_ACCESS_LOST_CLOSE, at: 900 }, 1000)).toBeNull();
    expect(revokedClose({ code: COLLAB_ACCESS_LOST_CLOSE, at: 1000 + REVOKED_CLOSE_MS }, 1000)).toBeNull();
    expect(revokedClose({ code: COLLAB_ACCESS_LOST_CLOSE, at: 1001 + REVOKED_CLOSE_MS }, 1000)).toContain('after');
    expect(revokedClose({ code: 1006, at: 2000 }, 1000)).toContain('1006');
    expect(revokedClose(null, 1000)).toContain('open');
});
