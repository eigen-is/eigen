import { describe, expect, test } from 'bun:test';
import { batchLog } from '@workspace/lib/sheets';
import { commentMapName } from '@workspace/lib/types/comments';
import type { DriveCollabType } from '@workspace/lib/types/drive';
import * as Y from 'yjs';
import { encodeCollabState } from '../../lib/document/collab-state';
import {
    addCard,
    buildCanvas,
    buildDoc,
    buildSheets,
    buildStickies,
    commentMade,
    entry,
} from '../fixtures/commented-documents';

// Every text of the hidden card opens with this, so one search of the bytes finds a trace of any of them.
const SECRET = 'SECRET';

type Kind = { type: DriveCollabType; build: () => Y.Doc; shown: string[]; hidden: string };

// Each kind with every card its reader shows, and one it doesn't.
const KINDS: Kind[] = [
    {
        type: 'doc',
        build: buildDoc,
        shown: ['c-band', 'c-box', 'c-chart', 'c-equation', 'c-figure', 'c-mark'],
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
    { type: 'stickies', build: buildStickies, shown: ['on-board'], hidden: 'off-board' },
];

function addSecretCard(doc: Y.Doc, { type, hidden }: Kind): void {
    addCard(doc, commentMapName(type), hidden, {
        title: `${SECRET} title`,
        description: `<p>${SECRET} description</p>`,
        creator: `${SECRET}@test.eigen.is`,
        chatName: `${SECRET}.eigenchat`,
        attachments: [`${SECRET}.pdf`],
        deletedAt: 1,
    });
}

const cardsOf = (doc: Y.Doc, type: DriveCollabType) => doc.getMap<unknown>(commentMapName(type));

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
    test.each(KINDS)('$type: keeps every card it shows whole, and no text of one it does not', async (kind) => {
        const { type, build, shown, hidden } = kind;
        const source = build();
        const updates = stored(
            source,
            () => addSecretCard(source, kind),
            () => {
                const card = cardsOf(source, type).get(hidden);
                if (card instanceof Y.Map) card.set('title', `${SECRET} retitled`);
            },
        );
        const bytes = await encodeCollabState(type, loaded(updates));

        expect(Buffer.from(bytes).includes(SECRET)).toBe(false);
        const cards = cardsOf(source, type).toJSON();
        expect(cardsOf(held(bytes), type).toJSON()).toEqual(Object.fromEntries(shown.map((id) => [id, cards[id]])));
    });

    test('a sheet comment the snapshot holds goes once a batch in the log deletes it', async () => {
        const doc = buildSheets();
        batchLog(doc).push([entry([{ kind: 'record', sheet: 's2', type: 'comment', id: 'c-tab-two' }])]);
        const state = held(await encodeCollabState('sheets', doc));
        expect([...cardsOf(state, 'sheets').keys()].sort()).toEqual(['c-added-sheet', 'c-op', 'c-snapshot']);
    });

    // A writer's open of the board gives such a card its thread, so it is still a card of the board.
    test('a board card without a chat name stays while a column lists it', async () => {
        const doc = buildStickies();
        addCard(doc, 'tasks', 'on-board', { title: 'An old note' });
        const state = held(await encodeCollabState('stickies', doc));
        expect(cardsOf(state, 'stickies').toJSON()).toEqual({
            'on-board': { id: 'on-board', title: 'An old note', description: '' },
        });
    });

    test.each(KINDS)(
        '$type: a malformed card that nothing shows goes, and does not throw',
        async ({ type, build, shown }) => {
            const doc = build();
            cardsOf(doc, type).set('c-garbage', `${SECRET} text`);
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
