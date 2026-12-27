import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { batchLog, writeBookSnapshot } from '@workspace/lib/sheets';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import { MAX_BATCH_JSON } from '@workspace/lib/sheets/limits';
import type { Placed } from '@workspace/lib/sheets/ops';
import type { ListedCell } from '@workspace/lib/test/sheet-runs';
import { bookFrom, listedBook } from '@workspace/lib/test/sheet-runs';
import * as Y from 'yjs';
import { workbookOf } from '../../../../../packages/sheet/src/test/book';
import type { YjsStatePayload } from '../../lib/collab/yjs-loader';
import { documentReferences } from '../../lib/document/references';
import { toTransferableBuffer } from '../../lib/document/transform/protocol';
import { runDocumentReferences } from '../../lib/document/transform/run-transform';
import {
    addCard,
    buildCanvas,
    buildDoc,
    buildSheets,
    buildStickies,
    commentMade,
    DRIVE_DOCUMENT,
    entry,
    figure,
    image,
    imageMade,
    paragraph,
} from '../fixtures/commented-documents';
import { GOLDEN_MEDIA_NAME, seedEigendoc } from '../fixtures/golden-documents';
import { rejectionOf } from '../rejection-test-helpers';

describe('documentReferences', () => {
    test('a doc names the figures of its body and every band, and the threads and files of the cards it anchors', () => {
        expect(documentReferences('doc', buildDoc())).toEqual({
            media: ['body.png', 'card.pdf', 'first-footer.png', 'header.png'],
            chat: [
                'thread-c-band',
                'thread-c-box',
                'thread-c-chart',
                'thread-c-equation',
                'thread-c-figure',
                'thread-c-second',
                'thread-c-sentence',
                'thread-c-word',
                'thread-mark',
            ],
        });
    });

    test.each(['slides', 'vector'] as const)(
        '%s names its images, frame pictures and the cards it anchors or has not deleted',
        (type) => {
            expect(documentReferences(type, buildCanvas())).toEqual({
                media: ['anchored.pdf', 'background.png', GOLDEN_MEDIA_NAME],
                chat: ['thread-anchored', 'thread-deleted-anchored', 'thread-document'],
            });
        },
    );

    // The image a batch of the log deletes stays named: the snapshot holds it until a fold takes the delete in.
    test('a workbook names the images and comments of every tab, in its snapshot and in the batches of its log', () => {
        expect(documentReferences('sheets', buildSheets())).toEqual({
            media: ['added-sheet.png', 'cell.pdf', 'op.png', 'renamed.png', 'snapshot.png', 'tab-two.png'],
            chat: ['thread-c-added-sheet', 'thread-c-op', 'thread-c-snapshot', 'thread-c-tab-two'],
        });
    });

    test('a board names the threads and files of the cards on it', () => {
        expect(documentReferences('stickies', buildStickies())).toEqual({
            media: ['note.pdf'],
            chat: ['thread-on-board'],
        });
    });

    test('a doc names the figure and the comment of a footnote', () => {
        const doc = new Y.Doc();
        const note = {
            type: 'footnote',
            attrs: { id: 'note-1' },
            content: [
                paragraph(figure('note.png'), {
                    type: 'text',
                    text: 'Noted',
                    marks: [{ type: 'comment', attrs: { cardId: 'c-note' } }],
                }),
            ],
        };
        seedEigendoc(doc, { type: 'doc', content: [paragraph({ type: 'text', text: 'Body' }, note)] });
        addCard(doc, 'comments', 'c-note', { chatName: 'thread-note' });
        expect(documentReferences('doc', doc)).toEqual({ media: ['note.png'], chat: ['thread-note'] });
    });

    test('a workbook with no snapshot yet names what the batches of its log bring in', () => {
        const doc = new Y.Doc();
        batchLog(doc).push([entry([imageMade('sheet-1', 'i1', 'first.png'), commentMade('sheet-1', 'c-first')], 0)]);
        addCard(doc, 'comments', 'c-first', { chatName: 'thread-first' });
        expect(documentReferences('sheets', doc)).toEqual({ media: ['first.png'], chat: ['thread-first'] });
        expect(documentReferences('sheets', new Y.Doc())).toEqual({ media: [], chat: [] });
    });

    // An undo is a batch like any other, so the image it brings back is named from the moment it is in the log. A
    // batch the load skips, of another generation or one the book refuses, still names what it would bring in.
    test('a batch names what it brings in whether the load lands it or not, and a delete or a move names nothing', () => {
        const doc = new Y.Doc();
        writeBookSnapshot(doc, encodeBook({ ...workbookOf({ id: 's1' }).content(), g: 1 }), undefined, null);
        batchLog(doc).push([
            entry([imageMade('s1', 'i1', 'made.png')]),
            entry([{ kind: 'record', sheet: 's1', type: 'image', id: 'i1' }]),
            entry([imageMade('s1', 'i1', 'undone.png')]),
            entry([imageMade('s1', 'i2', 'stale.png')], 7),
            entry([imageMade('s1', 'i3', 'refused.png'), { kind: 'sheet', delete: ['s1'] }]),
            entry([imageMade('gone', 'i4', 'no-sheet.png')]),
            entry([{ kind: 'record', sheet: 's1', type: 'image', id: 'i1', set: { x: 4 } }]),
            entry([{ kind: 'record', sheet: 's1', type: 'comment', id: 'c-moved', set: { row: 3 } }]),
        ]);
        addCard(doc, 'comments', 'c-moved', { chatName: 'thread-moved' });
        expect(documentReferences('sheets', doc)).toEqual({
            media: ['made.png', 'no-sheet.png', 'refused.png', 'stale.png', 'undone.png'],
            chat: [],
        });
    });

    test('a book over a limit, which no reader loads, still names its parts', () => {
        const [sheet] = listedBook(
            workbookOf({ id: 's1', records: { image: { i1: image('heavy.png') } } }).content(),
        ).sheets;
        // Five values on row 900,001 hold more slots than a book may.
        const cells = [0, 1, 2, 3, 4].map((column): Placed<ListedCell> => [900_000, column, { v: 1 }]);
        const doc = new Y.Doc();
        writeBookSnapshot(
            doc,
            encodeBook(bookFrom({ g: 1, now: 45_000, seed: 1, computed: true, sheets: [{ ...sheet, cells }] })),
            undefined,
            null,
        );
        expect(documentReferences('sheets', doc).media).toEqual(['heavy.png']);
    });

    test('a workbook stored in the format before names the images of its snapshot', () => {
        const fixture = join(
            import.meta.dir,
            '../../../../../packages/lib/src/test/fixtures/sheets/eigensheets-3.json',
        );
        const book = JSON.parse(readFileSync(fixture, 'utf8'));
        book.sheets[1].records = { image: { i1: image('old.png') } };
        const doc = new Y.Doc();
        writeBookSnapshot(doc, JSON.stringify(book), undefined, null);
        expect(documentReferences('sheets', doc).media).toEqual(['old.png']);
    });

    test('a card whose id is a property of every object is still a card', () => {
        const doc = new Y.Doc();
        seedEigendoc(doc, {
            type: 'doc',
            content: [
                paragraph({ type: 'text', text: 'Odd', marks: [{ type: 'comment', attrs: { cardId: '__proto__' } }] }),
            ],
        });
        addCard(doc, 'comments', '__proto__', { chatName: 'thread-proto', attachments: ['proto.pdf'] });
        expect(documentReferences('doc', doc)).toEqual({ media: ['proto.pdf'], chat: ['thread-proto'] });
    });

    test('a card it cannot read throws, so a sweep keeps every thread', () => {
        const doc = buildDoc();
        doc.getMap('comments').set('c-garbage', 'not a card');
        expect(() => documentReferences('doc', doc)).toThrow('Unreadable comment card c-garbage');
    });

    test('a card without a thread, which no editor writes, throws', () => {
        const doc = buildStickies();
        addCard(doc, 'tasks', 'on-board', { attachments: ['note.pdf'] });
        expect(() => documentReferences('stickies', doc)).toThrow('Unreadable comment card on-board');
    });

    // Reading the mark as no mark only keeps more, where a throw would stop every sweep of the document.
    test('a deleted mark that is no time reads as not deleted', () => {
        const doc = buildCanvas();
        addCard(doc, 'comments', 'c-odd', { chatName: 'thread-odd', attachments: ['odd.pdf'] });
        doc.getMap<Y.Map<unknown>>('comments').get('c-odd')?.set('deletedAt', 'yesterday');
        const references = documentReferences('vector', doc);
        expect(references.chat).toContain('thread-odd');
        expect(references.media).toContain('odd.pdf');
    });

    test.each([
        ['a number', 42],
        ['a Drive reference without its id', { ...DRIVE_DOCUMENT, id: undefined }],
        ['a Drive reference of no Drive type', { ...DRIVE_DOCUMENT, driveType: 'spreadsheet' }],
    ])('an attachment that is %s throws', (_, attachment) => {
        const doc = buildStickies();
        addCard(doc, 'tasks', 'on-board', { chatName: 'thread-on-board', attachments: [attachment] });
        expect(() => documentReferences('stickies', doc)).toThrow('Unreadable comment card on-board');
    });

    test.each([
        ['of another format', '{"f":"eigensheets/0"}'],
        ['of the format before', '{"version":2,"computed":true,"sheets":[]}'],
        ['that is no JSON', '{"f":"eigensheets/3",'],
        ['that is empty', ''],
    ])('a workbook snapshot %s throws, so a sweep deletes nothing', (_, text) => {
        const snapshot = buildSheets();
        snapshot.getMap('state').set('snapshot', text);
        expect(() => documentReferences('sheets', snapshot)).toThrow('Unreadable workbook snapshot');
    });

    // Every reader skips such an entry whole, so no workbook holds what it names.
    test('a log entry that is no batch names nothing, and the batches around it still do', () => {
        const doc = buildSheets();
        const before = documentReferences('sheets', doc);
        const late = imageMade('s1', 'i9', 'late.png');
        const never = imageMade('s1', 'i8', 'never.png');
        batchLog(doc).push([
            'not a batch',
            42,
            [entry([never])],
            { g: 1, now: 45_000, seed: 1, ops: [never] },
            JSON.stringify({ g: 1, now: 45_000, seed: 1, ops: [never, { kind: 'paint', sheet: 's1' }] }),
            // One code unit past the bound on a batch's text.
            entry([never]).padEnd(MAX_BATCH_JSON + 1, ' '),
            entry([late]),
        ]);
        expect(documentReferences('sheets', doc).media.sort()).toEqual([...before.media, 'late.png'].sort());
    });
});

const payloadOf = (doc: Y.Doc): YjsStatePayload => ({
    snapshot: null,
    updates: [{ id: 1, data: toTransferableBuffer(Y.encodeStateAsUpdate(doc)) }],
});

describe('runDocumentReferences', () => {
    test('a job reads the document in the transform process and answers its references', async () => {
        for (const [documentType, build] of [
            ['stickies', buildStickies],
            ['doc', buildDoc],
            ['sheets', buildSheets],
        ] as const) {
            const references = await runDocumentReferences({ documentType, source: payloadOf(build()) }, {});
            expect(references).toEqual(documentReferences(documentType, build()));
        }
    });

    test('a blob it cannot read fails the job, as a name in it would be missed', async () => {
        const corrupt: YjsStatePayload = {
            snapshot: null,
            updates: [{ id: 1, data: toTransferableBuffer(new Uint8Array([255, 1, 2, 3, 4, 5])) }],
        };
        expect((await rejectionOf(runDocumentReferences({ documentType: 'doc', source: corrupt }, {}))).message).toBe(
            'doc references transform failed (transform-failed): doc: 1 unreadable Yjs blobs',
        );
    });
});
