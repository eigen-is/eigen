import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { commentCardIdsIn } from '@workspace/lib/docs/eigendoc';
import { batchLog, readSheetsSnapshotJson, writeBookSnapshot } from '@workspace/lib/sheets';
import { decodeBook, encodeBook } from '@workspace/lib/sheets/book-codec';
import type { CellRun } from '@workspace/lib/sheets/ops';
import { listedBook } from '@workspace/lib/test/sheet-runs';
import type { CommentCard } from '@workspace/lib/types/comments';
import type { Snapshot } from '@workspace/lib/types/versioning';
import {
    activeCommentCardIds,
    readVectorFromDoc,
    VECTOR_STYLE_DEFAULTS,
    writeElementInDoc,
} from '@workspace/lib/vector';
import * as Y from 'yjs';
import { workbookOf } from '../../../../../packages/sheet/src/test/book';
import { COLLAB_DB_CONFIG } from '../../lib/collab/db-config';
import { docSnapshots } from '../../lib/collab/schema';
import { docFragments } from '../../lib/document/references';
import type { Drive } from '../../lib/drive/drive';
import { getHome } from '../../lib/home/get-home';
import type { Mount } from '../../lib/mount/mount';
import type { User } from '../../lib/user';
import * as snapshot from '../../lib/versioning/snapshot';
import { refusal, statusOf } from '../rejection-test-helpers';
import type { TestUser } from '../setup';
import { authedRequest, chatGet, chatPost, createTestUserOnStorage, driveGet, drivePost } from '../setup';
import { findOrFail, present } from '../wait-test-helpers';

const M = 'default';

let user: TestUser;
let owner: User;
let drive: Drive;
let rootId: string;

// A `local` mount, which keeps an open document's working copy in tmp/, as `s3` does.
beforeAll(async () => {
    user = await createTestUserOnStorage('local-fullnames', 'Restore');
    const home = await getHome(user.id);
    owner = home.user;
    drive = home.drive;
    rootId = (await drive.getRootFolder(M)).id;
});

// A workbook's snapshot text with `value` in A1, of generation `g`.
function bookText(value: string, g = 1): string {
    return encodeBook({ ...workbookOf({ id: 'sheet-1', cells: { A1: value } }).content(), g });
}

// What A1 of a workbook's stored snapshot holds, and the snapshot's generation.
function storedBook(doc: Y.Doc): { a1: unknown; g: number } {
    const book = present(decodeBook(readSheetsSnapshotJson(doc) ?? ''), 'the book snapshot');
    return { a1: listedBook(book).sheets[0].cells[0]?.[2].v, g: book.g };
}

// The version besides `saved`: the pre-restore snapshot.
async function preRestoreVersion(containerId: string, saved: string): Promise<string> {
    const versions = await driveGet<Snapshot[]>(user.sessionToken, user.id, M, `file/${containerId}/versions`);
    return findOrFail(versions, (version) => version.name !== saved).name;
}

// What an unclean shutdown leaves: the working copy in tmp/ holds the closed data.db's last edits, which its
// stored object lacks.
async function leaveCrashTemp(mount: Mount, dataDbId: string, stored: ArrayBuffer | null): Promise<void> {
    await Bun.write(mount.getTempPath(dataDbId), (await mount.readFile(dataDbId))!);
    const key = await mount.getStorageKey(dataDbId);
    if (stored) await mount.storage.write(key, stored);
    else await mount.storage.delete(key);
}

describe('a container restored after an unclean shutdown', () => {
    test('a chat keeps the edits only its crash temp holds in the pre-restore version', async () => {
        const t = user.sessionToken;
        const chat = await drivePost(t, user.id, M, `folder/${rootId}/create/chat`, { fileName: 'Talk' });
        await chatPost(t, user.id, M, `${chat.id}/messages`, { content: 'v1' });
        const saved = await drive.saveVersion(M, chat.id);
        await chatPost(t, user.id, M, `${chat.id}/messages`, { content: 'v2' });
        const { mount } = await drive.resolveFile(M, chat.id);
        const dataDb = (await mount.getChildByName(chat.id, 'data.db'))!;
        await mount.closeDatabase(dataDb.id, { skipFinalSnapshot: true });
        const versionsId = (await mount.getChildByName(chat.id, 'versions'))!.id;
        const savedFile = (await mount.getChildByName(versionsId, saved.name))!;
        await leaveCrashTemp(mount, dataDb.id, await mount.readBytes(savedFile.id));

        await drive.restoreContainer(M, chat.id, saved.name, owner);
        const messages = () => chatGet<{ content: string }[]>(t, user.id, M, `${chat.id}/messages`);
        expect((await messages()).map((message) => message.content)).toEqual(['v1']);

        await drive.restoreContainer(M, chat.id, await preRestoreVersion(chat.id, saved.name), owner);
        expect((await messages()).map((message) => message.content)).toEqual(['v1', 'v2']);
    });

    test('a document whose stored object is gone is restored over its crash temp, which the pre-restore version keeps', async () => {
        const doc = await drive.create(M, rootId, 'Plan', 'sheets', owner);
        const collab = await drive.getCollabDocument(M, doc.id);
        writeBookSnapshot(collab.doc, bookText('v1'), readSheetsSnapshotJson(collab.doc), null);
        const saved = await drive.saveVersion(M, doc.id);
        writeBookSnapshot(collab.doc, bookText('v2'), readSheetsSnapshotJson(collab.doc), null);
        await drive.closeCollabDocument(M, doc.id, { skipFinalSnapshot: true });
        const { mount } = await drive.resolveFile(M, doc.id);
        const dataDb = (await mount.getChildByName(doc.id, 'data.db'))!;
        await leaveCrashTemp(mount, dataDb.id, null);

        await drive.restoreContainer(M, doc.id, saved.name, owner);
        const marker = async () => {
            const reopened = await drive.getCollabDocument(M, doc.id);
            const { a1 } = storedBook(reopened.doc);
            await drive.closeCollabDocument(M, doc.id, { skipFinalSnapshot: true });
            return a1;
        };
        expect(await marker()).toBe('v1');

        await drive.restoreContainer(M, doc.id, await preRestoreVersion(doc.id, saved.name), owner);
        expect(await marker()).toBe('v2');
    });

    test('a restore whose write fails leaves the previous data.db at its key', async () => {
        const t = user.sessionToken;
        const chat = await drivePost(t, user.id, M, `folder/${rootId}/create/chat`, { fileName: 'Kept' });
        await chatPost(t, user.id, M, `${chat.id}/messages`, { content: 'saved' });
        const saved = await drive.saveVersion(M, chat.id);
        await chatPost(t, user.id, M, `${chat.id}/messages`, { content: 'tail' });
        const { mount } = await drive.resolveFile(M, chat.id);
        const dataDb = (await mount.getChildByName(chat.id, 'data.db'))!;
        // Closed first, so the only write to the key is the restore's own.
        await mount.closeDatabase(dataDb.id, { skipFinalSnapshot: true });
        const dataDbKey = await mount.getStorageKey(dataDb.id);
        const write = mount.storage.write.bind(mount.storage);
        const spy = spyOn(mount.storage, 'write').mockImplementation(async (key, data) => {
            if (key === dataDbKey) throw new Error('disk full');
            return write(key, data);
        });
        try {
            const restored = await authedRequest(
                t,
                `/drive/${user.id}/${M}/file/${chat.id}/versions/${saved.name}/restore`,
                { method: 'POST' },
            );
            expect(restored.status).toBe(500);
        } finally {
            spy.mockRestore();
        }
        const messages = await chatGet<{ content: string }[]>(t, user.id, M, `${chat.id}/messages`);
        expect(messages.map((message) => message.content)).toEqual(['saved', 'tail']);
    });
});

describe('a container in the trash', () => {
    test('takes no version back: the restore is a 404', async () => {
        const t = user.sessionToken;
        const chat = await drivePost(t, user.id, M, `folder/${rootId}/create/chat`, { fileName: 'Binned' });
        await chatPost(t, user.id, M, `${chat.id}/messages`, { content: 'saved' });
        const saved = await drive.saveVersion(M, chat.id);
        await drive.deletePath(M, chat.id, owner);

        expect(await refusal(drive.restoreContainer(M, chat.id, saved.name, owner))).toEqual({
            status: 404,
            message: 'File is in trash',
        });
    });
});

describe('a sheet version no book loads from', () => {
    test.each([
        ['a snapshot of the format before', JSON.stringify({ version: 2, computed: true, sheets: [] })],
        ['a snapshot that is no JSON', '{"f":"eigensheets/3",'],
        // Five values on row 900,001 hold more slots than a book may.
        [
            'a book over a limit',
            encodeBook({
                ...workbookOf({ id: 'sheet-1' }).content(),
                sheets: [
                    {
                        ...workbookOf({ id: 'sheet-1' }).content().sheets[0],
                        cells: [0, 1, 2, 3, 4].map((column): CellRun => [column, 900_000, 1]),
                    },
                ],
            }),
        ],
    ])(
        '%s is refused with 409, and the open sheet keeps its content, its log and its versions',
        async (_name, text) => {
            const sheets = await drive.create(M, rootId, `Budget ${crypto.randomUUID()}`, 'sheets', owner);
            const collab = await drive.getCollabDocument(M, sheets.id);
            const state = collab.doc.getMap<string>('state');
            state.set('snapshot', text);
            const old = await drive.saveVersion(M, sheets.id);
            const current = bookText('kept');
            state.set('snapshot', current);
            batchLog(collab.doc).push(['an entry']);
            const versions = (await drive.listVersions(M, sheets.id)).length;

            expect(await statusOf(drive.restoreContainer(M, sheets.id, old.name, owner))).toBe(409);
            expect(state.get('snapshot')).toBe(current);
            expect(batchLog(collab.doc).toArray()).toEqual(['an entry']);
            // Refused before the pre-restore version is taken.
            expect(await drive.listVersions(M, sheets.id)).toHaveLength(versions);
            await drive.closeCollabDocument(M, sheets.id);
        },
    );
});

describe('a sheet version refused on a sheet nobody has open', () => {
    test('closes the sheet it opened at once, so no linger folds it and no version appears', async () => {
        const sheets = await drive.create(M, rootId, `Shut ${crypto.randomUUID()}`, 'sheets', owner);
        const collab = await drive.getCollabDocument(M, sheets.id);
        collab.doc.getMap('state').set('snapshot', '{"f":"eigensheets/3",');
        const old = await drive.saveVersion(M, sheets.id);
        writeBookSnapshot(collab.doc, bookText('kept'), readSheetsSnapshotJson(collab.doc), null);
        batchLog(collab.doc).push(['an entry']);
        await drive.closeCollabDocument(M, sheets.id, { skipFinalSnapshot: true });
        const versions = (await drive.listVersions(M, sheets.id)).length;

        expect(await statusOf(drive.restoreContainer(M, sheets.id, old.name, owner))).toBe(409);
        expect(drive.hasCollabDocument(M, sheets.id)).toBe(false);
        expect(await drive.listVersions(M, sheets.id)).toHaveLength(versions);
        const reopened = await drive.getCollabDocument(M, sheets.id);
        expect(storedBook(reopened.doc).a1).toBe('kept');
        expect(batchLog(reopened.doc).toArray()).toEqual(['an entry']);
        await drive.closeCollabDocument(M, sheets.id, { skipFinalSnapshot: true });
    });
});

describe('a sheet version restored', () => {
    const typed = (g: number, value: string) =>
        JSON.stringify({
            g,
            now: 45_000,
            seed: 1,
            ops: [{ kind: 'input', sheet: 'sheet-1', cells: [[0, 0, { v: value }]] }],
        });

    test('is the book of its snapshot and its whole log, one generation past the open sheet', async () => {
        const sheets = await drive.create(M, rootId, 'Ledger', 'sheets', owner);
        const collab = await drive.getCollabDocument(M, sheets.id);
        writeBookSnapshot(collab.doc, bookText('stored', 3), readSheetsSnapshotJson(collab.doc), null);
        batchLog(collab.doc).push([typed(3, 'logged'), 42, typed(2, 'another generation')]);
        const saved = await drive.saveVersion(M, sheets.id);
        // The open sheet moved on two generations, as two replacing imports leave it.
        writeBookSnapshot(collab.doc, bookText('imported', 5), readSheetsSnapshotJson(collab.doc), null);
        batchLog(collab.doc).push([typed(5, 'typed since')]);

        await drive.restoreContainer(M, sheets.id, saved.name, owner);
        expect(storedBook(collab.doc)).toEqual({ a1: 'logged', g: 6 });
        expect(batchLog(collab.doc).length).toBe(0);

        // The pre-restore version holds the state the restore replaced, its log too.
        await drive.restoreContainer(M, sheets.id, await preRestoreVersion(sheets.id, saved.name), owner);
        expect(storedBook(collab.doc)).toEqual({ a1: 'typed since', g: 7 });
        await drive.closeCollabDocument(M, sheets.id);
    });

    // Two restores read the same state while the child builds their books. Both would write the same generation, so
    // a tab's batch made on the first restore's book would land on the second's.
    test('of two restores that read the same state, the second answers 409 and writes nothing', async () => {
        const sheets = await drive.create(M, rootId, `Twice ${crypto.randomUUID()}`, 'sheets', owner);
        const collab = await drive.getCollabDocument(M, sheets.id);
        writeBookSnapshot(collab.doc, bookText('saved'), readSheetsSnapshotJson(collab.doc), null);
        const saved = await drive.saveVersion(M, sheets.id);
        writeBookSnapshot(collab.doc, bookText('current'), readSheetsSnapshotJson(collab.doc), null);
        // Each restore saves the state it replaces after its book is built: both have read it once both are here. The
        // books build in parallel, so either restore can get here first.
        const save = snapshot.snapshotContainerDataDb;
        let arrived = 0;
        let bothRead = () => {};
        const bothHere = new Promise<void>((resolve) => (bothRead = resolve));
        let letSecondGo = () => {};
        const secondGoes = new Promise<void>((resolve) => (letSecondGo = resolve));
        const spy = spyOn(snapshot, 'snapshotContainerDataDb').mockImplementation(async (...args) => {
            arrived += 1;
            const turn = arrived;
            if (turn === 2) bothRead();
            await bothHere;
            if (turn === 2) await secondGoes;
            return save(...args);
        });
        try {
            const restores = [
                drive.restoreContainer(M, sheets.id, saved.name, owner),
                drive.restoreContainer(M, sheets.id, saved.name, owner),
            ];
            const first = await Promise.race(restores.map((restore, index) => restore.then(() => index)));
            const restored = readSheetsSnapshotJson(collab.doc);
            expect(storedBook(collab.doc)).toEqual({ a1: 'saved', g: 2 });
            batchLog(collab.doc).push([typed(2, 'typed on the first')]);
            letSecondGo();

            expect(await refusal(restores[1 - first])).toEqual({
                status: 409,
                message: 'The workbook changed during the restore',
            });
            expect(readSheetsSnapshotJson(collab.doc)).toBe(restored);
            expect(batchLog(collab.doc).toArray()).toEqual([typed(2, 'typed on the first')]);
        } finally {
            spy.mockRestore();
            await drive.closeCollabDocument(M, sheets.id, { skipFinalSnapshot: true });
        }
    });

    test('a version from before the first snapshot restores the blank book, past the open generation', async () => {
        const sheets = await drive.create(M, rootId, 'Blank', 'sheets', owner);
        const collab = await drive.getCollabDocument(M, sheets.id);
        const saved = await drive.saveVersion(M, sheets.id);
        writeBookSnapshot(collab.doc, bookText('later', 4), readSheetsSnapshotJson(collab.doc), null);

        await drive.restoreContainer(M, sheets.id, saved.name, owner);
        expect(storedBook(collab.doc)).toEqual({ a1: undefined, g: 5 });
        await drive.closeCollabDocument(M, sheets.id);
    });

    test('a sheet nobody has open closes again after the restore, with the restored book stored', async () => {
        const sheets = await drive.create(M, rootId, 'Closed', 'sheets', owner);
        const collab = await drive.getCollabDocument(M, sheets.id);
        writeBookSnapshot(collab.doc, bookText('v1'), readSheetsSnapshotJson(collab.doc), null);
        const saved = await drive.saveVersion(M, sheets.id);
        writeBookSnapshot(collab.doc, bookText('v2', 2), readSheetsSnapshotJson(collab.doc), null);
        await drive.closeCollabDocument(M, sheets.id, { skipFinalSnapshot: true });

        await drive.restoreContainer(M, sheets.id, saved.name, owner);
        expect(drive.hasCollabDocument(M, sheets.id)).toBe(false);
        const reopened = await drive.getCollabDocument(M, sheets.id);
        expect(storedBook(reopened.doc)).toEqual({ a1: 'v1', g: 3 });
        await drive.closeCollabDocument(M, sheets.id, { skipFinalSnapshot: true });
    });
});

describe('a sheet whose data.db is gone', () => {
    test('is restored from the bytes of the version as they are, since no open document says a generation', async () => {
        const sheets = await drive.create(M, rootId, 'Gone', 'sheets', owner);
        const collab = await drive.getCollabDocument(M, sheets.id);
        writeBookSnapshot(collab.doc, bookText('v1', 3), readSheetsSnapshotJson(collab.doc), null);
        batchLog(collab.doc).push(['an entry']);
        const saved = await drive.saveVersion(M, sheets.id);
        await drive.closeCollabDocument(M, sheets.id);

        const { mount } = await drive.resolveFile(M, sheets.id);
        const dataDb = present(await mount.getChildByName(sheets.id, 'data.db'), 'the data.db');
        // A reindex can leave data.db cached, and a cached db reopens without looking at storage.
        await mount.reindexQueue?.drain();
        await mount.closeDatabase(dataDb.id);
        await mount.storage.delete(await mount.getStorageKey(dataDb.id));
        expect(await statusOf(drive.getCollabDocument(M, sheets.id))).toBe(410);

        await drive.restoreContainer(M, sheets.id, saved.name, owner);
        const reopened = await drive.getCollabDocument(M, sheets.id);
        expect(storedBook(reopened.doc)).toEqual({ a1: 'v1', g: 3 });
        expect(batchLog(reopened.doc).toArray()).toEqual(['an entry']);
        await drive.closeCollabDocument(M, sheets.id, { skipFinalSnapshot: true });
    });
});

describe('a document with an unreadable blob in its data.db', () => {
    // The zstd magic and then nothing a decoder reads, long enough to find again in a version's bytes.
    const garbage = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0xde, 0xad, 0xbe, 0xef, 0x0e, 0x16, 0xe0, 0x5a, 1, 2, 3, 4]);

    // Saves a version holding `v1`, stores `v2` after it, and then breaks every snapshot of the closed data.db.
    async function damaged(type: 'doc' | 'sheets', write: (doc: Y.Doc, value: string) => void) {
        const created = await drive.create(M, rootId, `Damaged ${type}`, type, owner);
        const collab = await drive.getCollabDocument(M, created.id);
        write(collab.doc, 'v1');
        const saved = await drive.saveVersion(M, created.id);
        write(collab.doc, 'v2');
        await drive.closeCollabDocument(M, created.id);
        await drive.withDatabase(M, COLLAB_DB_CONFIG, collab.dataDbPathId, async ({ db }) => {
            db.update(docSnapshots).set({ stateData: garbage }).run();
        });
        return { id: created.id, saved: saved.name };
    }

    // The pre-restore version is the damaged data.db as it was, so the blob is not lost with the restore.
    async function preRestoreHoldsGarbage(containerId: string, saved: string): Promise<boolean> {
        const { mount } = await drive.resolveFile(M, containerId);
        const versions = present(await mount.getChildByName(containerId, 'versions'), 'the versions folder');
        const version = present(
            await mount.getChildByName(versions.id, await preRestoreVersion(containerId, saved)),
            'the pre-restore version',
        );
        const bytes = present(await mount.readBytes(version.id), "the pre-restore version's bytes");
        return Buffer.from(bytes).includes(garbage);
    }

    test('a doc takes the version in place of its data.db, and the damaged one is kept as a version', async () => {
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        try {
            const doc = await damaged('doc', (yDoc, value) => yDoc.getMap('restore').set('value', value));

            await drive.restoreContainer(M, doc.id, doc.saved, owner);

            const reopened = await drive.getCollabDocument(M, doc.id);
            expect(reopened.doc.getMap('restore').get('value')).toBe('v1');
            await drive.closeCollabDocument(M, doc.id, { skipFinalSnapshot: true });
            expect(await preRestoreHoldsGarbage(doc.id, doc.saved)).toBe(true);
        } finally {
            errors.mockRestore();
        }
    });

    test('a sheet takes the version in place of its data.db, and the damaged one is kept as a version', async () => {
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        try {
            const sheets = await damaged('sheets', (yDoc, value) =>
                writeBookSnapshot(yDoc, bookText(value), readSheetsSnapshotJson(yDoc), null),
            );

            await drive.restoreContainer(M, sheets.id, sheets.saved, owner);

            const reopened = await drive.getCollabDocument(M, sheets.id);
            expect(storedBook(reopened.doc).a1).toBe('v1');
            await drive.closeCollabDocument(M, sheets.id, { skipFinalSnapshot: true });
            expect(await preRestoreHoldsGarbage(sheets.id, sheets.saved)).toBe(true);
        } finally {
            errors.mockRestore();
        }
    });
});

// A comment on a word inside a commented sentence, whose text holds both cards.
describe('a docs comment that overlaps another, deleted after a version', () => {
    test('comes back beside the other when the version is restored', async () => {
        const path = await drive.create(M, rootId, 'Overlap', 'doc', owner);
        const { doc } = await drive.getCollabDocument(M, path.id);
        const text = new Y.XmlText();
        const paragraph = new Y.XmlElement('paragraph');
        doc.transact(() => {
            paragraph.insert(0, [text]);
            doc.getXmlFragment('default').insert(0, [paragraph]);
            text.insert(0, 'word', { comment: { cardId: 'c-word c-sentence' } });
        });
        const saved = await drive.saveVersion(M, path.id);
        text.format(0, 4, { comment: { cardId: 'c-sentence' } });
        const anchored = () => [...commentCardIdsIn(docFragments(doc))];
        expect(anchored()).toEqual(['c-sentence']);

        await drive.restoreContainer(M, path.id, saved.name, owner);
        expect(anchored()).toEqual(['c-word', 'c-sentence']);
        await drive.closeCollabDocument(M, path.id, { skipFinalSnapshot: true });
    });
});

describe('a canvas comment deleted after a version', () => {
    // The canvas card as the comments pane reads it, with only the fields the active set looks at.
    function cardsOf(doc: Y.Doc): Record<string, CommentCard> {
        const cards: Record<string, CommentCard> = {};
        for (const [id, card] of doc.getMap('comments')) {
            if (!(card instanceof Y.Map)) continue;
            const deletedAt = card.get('deletedAt');
            cards[id] = {
                id,
                title: '',
                description: '',
                chatName: `${id}.eigenchat`,
                deletedAt: typeof deletedAt === 'number' ? deletedAt : undefined,
            };
        }
        return cards;
    }

    test('comes back with its element when the version is restored', async () => {
        const board = await drive.create(M, rootId, 'Board', 'vector', owner);
        const { doc } = await drive.getCollabDocument(M, board.id);
        const card = new Y.Map<unknown>();
        doc.transact(() => {
            card.set('id', 'c1');
            card.set('title', 'Fix the logo');
            doc.getMap('comments').set('c1', card);
            writeElementInDoc(doc, { type: 'rectangle', commentCardIds: '["c1"]' }, 'a0', VECTOR_STYLE_DEFAULTS, 'r1');
        });
        const saved = await drive.saveVersion(M, board.id);

        // The canvas delete: the card stays, marked, and the element loses its anchor.
        doc.transact(() => {
            card.set('deletedAt', Date.now());
            const element = doc.getMap('elements').get('r1');
            if (element instanceof Y.Map) element.set('commentCardIds', '');
        });
        const active = () => activeCommentCardIds(readVectorFromDoc(doc).elements, cardsOf(doc));
        expect(active().has('c1')).toBe(false);

        await drive.restoreContainer(M, board.id, saved.name, owner);
        expect(readVectorFromDoc(doc).elements.map((el) => el.commentCardIds)).toEqual(['["c1"]']);
        expect(active().has('c1')).toBe(true);
        await drive.closeCollabDocument(M, board.id, { skipFinalSnapshot: true });
    });
});
