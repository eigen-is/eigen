import { describe, expect, test } from 'bun:test';
import { batchLog } from '@workspace/lib/sheets';
import { commentMapName } from '@workspace/lib/types/comments';
import type { DriveCollabType } from '@workspace/lib/types/drive';
import * as Y from 'yjs';
import { encodeCollabState } from '../../lib/document/collab-state';
import {
    addCard,
    addMarkedCard,
    buildCanvas,
    buildDoc,
    buildSheets,
    buildStickies,
    commentMade,
    entry,
} from '../fixtures/commented-documents';
import { present } from '../wait-test-helpers';

const SECRET = 'SECRET';

type Kind = { type: DriveCollabType; build: () => Y.Doc; shown: string[]; hidden: string };

// Each kind that leaves cards out, with every card its reader shows and one it doesn't.
const KINDS: Kind[] = [
    {
        type: 'doc',
        build: buildDoc,
        shown: ['c-band', 'c-box', 'c-chart', 'c-equation', 'c-figure', 'c-mark', 'c-second', 'c-sentence', 'c-word'],
        hidden: 'c-loose',
    },
    {
        type: 'slides',
        build: buildCanvas,
        shown: ['c-anchored', 'c-deleted-anchored', 'c-document'],
        hidden: 'c-deleted',
    },
    {
        type: 'vector',
        build: buildCanvas,
        shown: ['c-anchored', 'c-deleted-anchored', 'c-document'],
        hidden: 'c-deleted',
    },
    {
        type: 'sheets',
        build: () => {
            const doc = buildSheets();
            // Made and deleted by batches of the log, so the snapshot never held it.
            batchLog(doc).push([
                entry([commentMade('s1', 'c-gone')]),
                entry([{ kind: 'record', sheet: 's1', type: 'comment', id: 'c-gone' }]),
            ]);
            return doc;
        },
        shown: ['c-added-sheet', 'c-op', 'c-snapshot', 'c-tab-two'],
        hidden: 'c-gone',
    },
];

const cardsOf = (doc: Y.Doc, type: DriveCollabType) => doc.getMap<Y.Map<unknown>>(commentMapName(type));

// The document a reader holds after applying the bytes to an empty one.
function held(bytes: Uint8Array): Y.Doc {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, bytes);
    return doc;
}

// The document as the transform process gets it: what it held before the edits, then each edit as an update of its own.
function stored(doc: Y.Doc, ...edits: (() => void)[]): Uint8Array[] {
    const updates = [Y.encodeStateAsUpdate(doc)];
    doc.on('update', (update: Uint8Array) => updates.push(update));
    for (const edit of edits) edit();
    return updates;
}

function loaded(updates: Uint8Array[]): Y.Doc {
    const doc = new Y.Doc();
    for (const update of updates) Y.applyUpdate(doc, update);
    return doc;
}

describe('encodeCollabState', () => {
    test.each(KINDS)(
        '$type: keeps every card it shows whole, and no text of one it does not',
        async ({ type, build, shown, hidden }) => {
            const source = build();
            const updates = stored(
                source,
                () => addMarkedCard(source, type, hidden, SECRET, { deletedAt: 1 }),
                () => present(cardsOf(source, type).get(hidden), 'the hidden card').set('title', `${SECRET} retitled`),
            );
            const bytes = await encodeCollabState(type, loaded(updates));

            expect(Buffer.from(bytes).includes(SECRET)).toBe(false);
            const cards = cardsOf(source, type).toJSON();
            expect(cardsOf(held(bytes), type).toJSON()).toEqual(Object.fromEntries(shown.map((id) => [id, cards[id]])));
        },
    );

    test('a sheet comment the snapshot holds goes once a batch in the log deletes it', async () => {
        const doc = buildSheets();
        batchLog(doc).push([entry([{ kind: 'record', sheet: 's2', type: 'comment', id: 'c-tab-two' }])]);
        const state = held(await encodeCollabState('sheets', doc));
        expect([...cardsOf(state, 'sheets').keys()].sort()).toEqual(['c-added-sheet', 'c-op', 'c-snapshot']);
    });

    // A board's delete removes the card, and a writer's open puts a card no column lists back in one.
    test('a board keeps every card, such as one no column lists or one without a chat name', async () => {
        const doc = buildStickies();
        addCard(doc, 'tasks', 'on-board', { title: 'An old note' });
        const cards = cardsOf(doc, 'stickies').toJSON();
        expect(Object.keys(cards).sort()).toEqual(['off-board', 'on-board']);
        const state = held(await encodeCollabState('stickies', doc));
        expect(cardsOf(state, 'stickies').toJSON()).toEqual(cards);
    });

    test('a canvas comment whose id is `__proto__` stays', async () => {
        const doc = buildCanvas();
        addCard(doc, 'comments', '__proto__', { chatName: 'thread-proto' });
        const state = held(await encodeCollabState('vector', doc));
        expect(cardsOf(state, 'vector').has('__proto__')).toBe(true);
    });

    test.each(KINDS)(
        '$type: a malformed card that nothing shows goes, and does not throw',
        async ({ type, build, shown }) => {
            const doc = build();
            doc.getMap(commentMapName(type)).set('c-garbage', `${SECRET} text`);
            addCard(doc, commentMapName(type), 'c-odd', {
                title: SECRET,
                chatName: 42,
                attachments: [42],
                deletedAt: 'x',
            });
            const bytes = await encodeCollabState(type, doc);
            expect(Buffer.from(bytes).includes(SECRET)).toBe(false);
            expect([...cardsOf(held(bytes), type).keys()].sort()).toEqual(shown);
        },
    );

    test('a workbook no book loads from keeps no card, and does not throw', async () => {
        const doc = buildSheets();
        doc.getMap('state').set('snapshot', '{"f":"eigensheets/3",');
        expect(cardsOf(held(await encodeCollabState('sheets', doc)), 'sheets').size).toBe(0);
    });

    test.each([
        ['a document with cards', buildDoc],
        ['a document without one', () => new Y.Doc()],
    ])('%s: an update whose predecessor is missing leaves nothing in the bytes', async (_, build) => {
        const source = build();
        const text = source.getText('probe');
        const [before, , orphan] = stored(
            source,
            () => text.insert(0, 'lost'),
            () => text.insert(4, SECRET),
        );
        const doc = loaded([before, orphan]);
        // Yjs itself would send it.
        expect(Buffer.from(Y.encodeStateAsUpdate(doc)).includes(SECRET)).toBe(true);
        expect(Buffer.from(await encodeCollabState('doc', doc)).includes(SECRET)).toBe(false);
    });

    test.each(KINDS)('$type: with no hidden card the bytes are the whole state', async ({ type, build, shown }) => {
        const doc = build();
        for (const id of [...cardsOf(doc, type).keys()]) if (!shown.includes(id)) cardsOf(doc, type).delete(id);
        const whole = Y.encodeStateAsUpdate(doc);
        expect(await encodeCollabState(type, doc)).toEqual(whole);
    });
});
