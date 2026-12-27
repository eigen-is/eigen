// One document of each kind with comment cards on it, as the editors write them: cards its content anchors, in every
// place a kind can anchor one, and a card it does not show.

import { batchLog, writeBookSnapshot } from '@workspace/lib/sheets';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { ImageRecord, Op } from '@workspace/lib/sheets/ops';
import { listedBook, sheetAdd } from '@workspace/lib/test/sheet-runs';
import type { CommentCard, CommentMapName } from '@workspace/lib/types/comments';
import { commentMapName } from '@workspace/lib/types/comments';
import type { DriveCollabType } from '@workspace/lib/types/drive';
import { DRIVE_MIME_DOC, DRIVE_TYPE_DOC } from '@workspace/lib/types/drive';
import type { AttachmentReference } from '@workspace/lib/types/drive-reference';
import type { VectorScene } from '@workspace/lib/vector';
import { serializeBackgroundFill } from '@workspace/lib/vector';
import { writeMathml } from '@workspace/math';
import * as Y from 'yjs';
import { workbookOf } from '../../../../../packages/sheet/src/test/book';
import { buildGoldenDeckScene, seedBand, seedEigendoc, seedVectorDoc } from './golden-documents';

// A container document attached to a card names a Drive id, never a file in media/.
export const DRIVE_DOCUMENT: AttachmentReference = {
    type: 'reference',
    ownerId: 'u1',
    mountId: 'default',
    id: 'path-1',
    name: 'Plan.eigendoc',
    driveType: DRIVE_TYPE_DOC,
    mimeType: DRIVE_MIME_DOC,
};

// A card as the comment hooks write it: a Y.Map in the host's card map, its attachments a plain list.
export function addCard(
    doc: Y.Doc,
    mapName: CommentMapName,
    id: string,
    fields: Partial<Record<keyof CommentCard, unknown>> = {},
): void {
    const card = new Y.Map<unknown>();
    card.set('id', id);
    card.set('title', id);
    card.set('description', '');
    for (const [field, value] of Object.entries(fields)) card.set(field, value);
    doc.getMap(mapName).set(id, card);
}

// A card whose every text opens with `mark`, so one search of a document's bytes finds a trace of any of them.
export function addMarkedCard(
    doc: Y.Doc,
    type: DriveCollabType,
    id: string,
    mark: string,
    fields: Partial<Record<keyof CommentCard, unknown>> = {},
): void {
    addCard(doc, commentMapName(type), id, {
        title: `${mark} title`,
        description: `<p>${mark} description</p>`,
        creator: `${mark}@test.eigen.is`,
        chatName: `${mark}.eigenchat`,
        attachments: [`${mark}.pdf`],
        ...fields,
    });
}

export const paragraph = (...content: object[]) => ({ type: 'paragraph', content });
export const figure = (mediaName: string, commentCardId: string | null = null) => ({
    type: 'figure',
    attrs: { mediaName, commentCardId },
});

export function buildDoc(): Y.Doc {
    const doc = new Y.Doc();
    seedEigendoc(doc, {
        type: 'doc',
        content: [
            paragraph(
                figure('body.png', 'c-figure c-second'),
                { type: 'chart', attrs: { commentCardId: 'c-chart' } },
                {
                    type: 'equation',
                    attrs: { mathml: writeMathml([{ kind: 'identifier', text: 'x' }]), commentCardId: 'c-equation' },
                },
            ),
            paragraph({
                type: 'text',
                text: 'Two overlap',
                marks: [
                    { type: 'comment', attrs: { cardId: 'c-word' } },
                    { type: 'comment', attrs: { cardId: 'c-sentence' } },
                ],
            }),
            paragraph({
                type: 'textBox',
                attrs: { commentCardId: 'c-box' },
                content: [paragraph({ type: 'text', text: 'In a box' })],
            }),
        ],
    });
    // Text commented on before comments could overlap: its mark has the plain key, where today's has a hash.
    const line = new Y.XmlElement('paragraph');
    const text = new Y.XmlText();
    line.insert(0, [text]);
    doc.getXmlFragment('default').push([line]);
    text.insert(0, 'Marked', { comment: { cardId: 'c-mark' } });
    seedBand(doc, 'header', paragraph(figure('header.png')));
    // A first-page band prints only while page 1 differs, but turning that back on shows it again.
    seedBand(doc, 'footerFirst', paragraph(figure('first-footer.png', 'c-band')));
    addCard(doc, 'comments', 'c-mark', { chatName: 'thread-mark', attachments: ['card.pdf', DRIVE_DOCUMENT] });
    for (const id of ['c-figure', 'c-second', 'c-chart', 'c-equation', 'c-word', 'c-sentence', 'c-box', 'c-band']) {
        addCard(doc, 'comments', id, { chatName: `thread-${id}` });
    }
    addCard(doc, 'comments', 'c-loose', { chatName: 'thread-loose', attachments: ['loose.pdf'] });
    return doc;
}

export function buildCanvas(): Y.Doc {
    const golden = buildGoldenDeckScene();
    const scene: VectorScene = {
        ...golden,
        frames: golden.frames.map((frame) =>
            frame.id === 'frame-3'
                ? {
                      ...frame,
                      background: serializeBackgroundFill({ type: 'image', mediaName: 'background.png', fit: 'cover' }),
                  }
                : frame,
        ),
        elements: golden.elements.map((el) =>
            el.id === 'el-1'
                ? { ...el, commentCardIds: JSON.stringify(['c-anchored', 'c-deleted-anchored', 'c-missing']) }
                : el,
        ),
    };
    const doc = new Y.Doc();
    seedVectorDoc(doc, scene);
    addCard(doc, 'comments', 'c-anchored', { chatName: 'thread-anchored', attachments: ['anchored.pdf'] });
    addCard(doc, 'comments', 'c-document', { chatName: 'thread-document', attachments: [DRIVE_DOCUMENT] });
    // An undo or a restore that brings the anchor back brings its deleted card back.
    addCard(doc, 'comments', 'c-deleted-anchored', { chatName: 'thread-deleted-anchored', deletedAt: 1 });
    addCard(doc, 'comments', 'c-deleted', { chatName: 'thread-deleted', attachments: ['deleted.pdf'], deletedAt: 1 });
    return doc;
}

export const image = (mediaName: string): ImageRecord => ({
    index: 'a0',
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    mediaName,
});
// A log entry: one batch's text, written on the stored book's generation, or on another.
export const entry = (ops: Op[], g = 1): string => JSON.stringify({ g, now: 45_000, seed: 1, ops });
export const imageMade = (sheet: string, id: string, mediaName: string): Op => ({
    kind: 'record',
    sheet,
    type: 'image',
    id,
    set: image(mediaName),
    whole: 1,
});
export const commentMade = (sheet: string, id: string): Op => ({
    kind: 'record',
    sheet,
    type: 'comment',
    id,
    set: { row: 0, column: 0 },
    whole: 1,
});

export function buildSheets(): Y.Doc {
    const book = workbookOf(
        {
            id: 's1',
            name: 'One',
            cells: { A1: 'a' },
            records: { image: { i1: image('snapshot.png') }, comment: { 'c-snapshot': { row: 0, column: 0 } } },
        },
        {
            id: 's2',
            name: 'Two',
            records: { image: { i2: image('tab-two.png') }, comment: { 'c-tab-two': { row: 1, column: 1 } } },
        },
    );
    const three = workbookOf({
        id: 's3',
        name: 'Three',
        records: { image: { i4: image('added-sheet.png') }, comment: { 'c-added-sheet': { row: 0, column: 0 } } },
    });
    const [added] = listedBook(three.content()).sheets;
    // The batches a tab sent since the last fold: a new image, a renamed upload, a comment made, an image deleted and
    // a whole new tab.
    const entries = [
        entry([imageMade('s2', 'i3', 'op.png')]),
        entry([{ kind: 'record', sheet: 's1', type: 'image', id: 'i1', set: { mediaName: 'renamed.png' } }]),
        entry([commentMade('s1', 'c-op')]),
        entry([{ kind: 'record', sheet: 's2', type: 'image', id: 'i2' }]),
        entry([sheetAdd([added])]),
    ];
    const doc = new Y.Doc();
    writeBookSnapshot(doc, encodeBook({ ...book.content(), g: 1 }), undefined, null);
    batchLog(doc).push(entries);
    for (const id of ['c-snapshot', 'c-tab-two', 'c-op', 'c-added-sheet']) {
        addCard(doc, 'comments', id, { chatName: `thread-${id}` });
    }
    addCard(doc, 'comments', 'c-snapshot', { chatName: 'thread-c-snapshot', attachments: ['cell.pdf'] });
    addCard(doc, 'comments', 'c-loose', { chatName: 'thread-loose', attachments: ['loose.pdf'] });
    return doc;
}

export function buildStickies(): Y.Doc {
    const doc = new Y.Doc();
    addCard(doc, 'tasks', 'on-board', { chatName: 'thread-on-board', attachments: ['note.pdf', DRIVE_DOCUMENT] });
    addCard(doc, 'tasks', 'off-board', { chatName: 'thread-off-board', attachments: ['off-board.pdf'] });
    const column = new Y.Map<unknown>();
    column.set('title', 'To do');
    column.set('taskIds', Y.Array.from(['on-board']));
    doc.getMap('columns').set('c1', column);
    doc.getArray<string>('columnOrder').push(['c1']);
    return doc;
}
