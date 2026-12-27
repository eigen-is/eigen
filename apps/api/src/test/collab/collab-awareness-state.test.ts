import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { EditorState } from '@tiptap/pm/state';
import { EditorView } from '@tiptap/pm/view';
import { yCursorPlugin, ySyncPlugin } from '@tiptap/y-tiptap';
import { COLLAB_AWARENESS_MESSAGE, COLLAB_SYNC_MESSAGE } from '@workspace/lib/constants/collab';
import type { DriveCollabType, DrivePath } from '@workspace/lib/types/drive';
import { JSDOM } from 'jsdom';
import * as decoding from 'lib0/decoding';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { isAwarenessState } from '../../lib/collab/awareness-state';
import type { CollabDocument } from '../../lib/collab/collab-document';
import { docSchema } from '../../lib/document/doc-schema';
import { getHome } from '../../lib/home/get-home';
import type { User } from '../../lib/user';
import { awarenessFrame, makeSpyConn, syncFrame } from '../collab-test-helpers';
import type { TestUser } from '../setup';
import { driveGet, drivePost, firstMountId, getTestContext } from '../setup';

// What a peer's live state may hold. A Docs editor draws the others' cursors in the same step that puts their edits on
// the screen, so a cursor its library can't read keeps an edit off the screen, and the next letter typed deletes that
// edit for everyone. A reader may send awareness too, so the server must refuse such a state.

const STEP_1 = syncProtocol.messageYjsSyncStep1;

const writer = async () => true;
const reader = async () => false;

// The browser page the editors draw in, set up after the API, which takes a process with a window for a browser.
const page = new JSDOM().window;
const before = new Map(['window', 'document'].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
beforeAll(async () => {
    await getTestContext();
    Object.defineProperty(globalThis, 'window', { value: page, configurable: true });
    Object.defineProperty(globalThis, 'document', { value: page.document, configurable: true });
});
afterAll(() => {
    for (const [name, descriptor] of before) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
    }
});

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

async function openDocument(owner: TestUser): Promise<CollabDocument> {
    const mountId = await firstMountId(owner.sessionToken, owner.id);
    const root = await driveGet<DrivePath>(owner.sessionToken, owner.id, mountId, 'root');
    const doc = await drivePost<DrivePath>(owner.sessionToken, owner.id, mountId, `folder/${root.id}/create/doc`, {
        fileName: `Awareness state ${crypto.randomUUID()}`,
    });
    return (await getHome(owner.id)).drive.getCollabDocument(mountId, doc.id);
}

// A browser tab with the document open in the editor Docs builds on, fed the frames the server sent it.
async function openTab(collab: CollabDocument, user: User) {
    const conn = makeSpyConn();
    const doc = new Y.Doc();
    const awareness = new awarenessProtocol.Awareness(doc);
    const edits: Uint8Array[] = [];
    doc.on('update', (update: Uint8Array, origin: unknown) => {
        if (origin !== conn) edits.push(update);
    });
    collab.subscribe(user, conn);
    cleanups.push(() => {
        collab.unsubscribe(conn);
        doc.destroy();
    });

    const receive = () => {
        for (const frame of conn.sent.splice(0)) {
            const decoder = decoding.createDecoder(frame);
            const type = decoding.readVarUint(decoder);
            // A handler that throws ends that message alone: the socket stays open and the next one still arrives.
            try {
                if (type === COLLAB_AWARENESS_MESSAGE) {
                    awarenessProtocol.applyAwarenessUpdate(awareness, decoding.readVarUint8Array(decoder), conn);
                } else if (type === COLLAB_SYNC_MESSAGE && decoding.readVarUint(decoder) !== STEP_1) {
                    syncProtocol.readUpdate(decoder, doc, conn);
                }
            } catch {}
        }
    };
    await collab.handleMessage(
        conn,
        syncFrame((encoder) => syncProtocol.writeSyncStep1(encoder, doc)),
        writer,
    );
    receive();

    const view = new EditorView(document.createElement('div'), {
        state: EditorState.create({
            schema: docSchema(),
            plugins: [ySyncPlugin(doc.getXmlFragment('default')), yCursorPlugin(awareness)],
        }),
    });
    cleanups.push(() => view.destroy());

    return {
        receive,
        text: () => view.state.doc.textContent,
        type: async (text: string) => {
            view.dispatch(view.state.tr.insertText(text, view.state.doc.content.size - 1));
            for (const update of edits.splice(0)) {
                await collab.handleMessage(
                    conn,
                    syncFrame((encoder) => syncProtocol.writeUpdate(encoder, update)),
                    writer,
                );
            }
        },
    };
}

test("a reader's cursor can't keep an edit off a screen, get it deleted or stop an editor from opening", async () => {
    const { alice, bob } = await getTestContext();
    const collab = await openDocument(alice.user);
    const [owner, guest] = [(await getHome(alice.user.id)).user, (await getHome(bob.user.id)).user];
    const mine = await openTab(collab, owner);
    const toms = await openTab(collab, owner);
    const guestConn = makeSpyConn();
    collab.subscribe(guest, guestConn);
    cleanups.push(() => collab.unsubscribe(guestConn));

    const user = { userId: guest.id, name: guest.name, color: '#123456' };
    const state = { user, cursor: { anchor: null, head: null } };
    await collab.handleMessage(guestConn, awarenessFrame([{ clientId: 1, clock: 1, state }]), reader);
    mine.receive();
    await toms.type("Tom's line");
    mine.receive();
    const shown = mine.text();
    await mine.type('!');

    expect({ shown, stored: collab.doc.getXmlFragment('default').toString() }).toEqual({
        shown: "Tom's line",
        stored: "<paragraph>Tom's line!</paragraph>",
    });
    expect((await openTab(collab, owner)).text()).toBe("Tom's line!");
});

const ME = { userId: 'me', name: 'Me', color: '#123456' };
const ID = { client: 4294967295, clock: 0 };
// What a Docs tab sends for a caret. A part the position doesn't need is null.
const IN_TEXT = { type: ID, tname: null, item: { client: 7, clock: 12 }, assoc: -1 };
const AT_START = { type: null, tname: 'default', item: null, assoc: -1 };
const IN_EMPTY_LINE = { type: ID, tname: null, item: null, assoc: 0 };

const anchorOf = (anchor: unknown) => ({ user: ME, cursor: { anchor, head: IN_TEXT } });

describe('a state every editor can draw passes', () => {
    test.each<[string, DriveCollabType, unknown]>([
        ['a tab that has not published anything', 'doc', {}],
        ['a tab with a selection and no name yet', 'vector', { selection: [], frameId: '' }],
        ['a caret in a text', 'doc', { user: ME, cursor: { anchor: IN_TEXT, head: IN_EMPTY_LINE } }],
        ['a caret at the start of a header', 'doc', anchorOf({ ...AT_START, tname: 'header' })],
        ['a position with only the part it uses', 'doc', anchorOf({ item: ID })],
        ['a doc without the focus', 'doc', { user: ME, cursor: null }],
        ['a pointer on a slide', 'slides', { user: ME, cursor: { x: -3.5, y: 1e6 }, selection: ['a'], frameId: 'f' }],
        ['a pointer that left the drawing', 'vector', { user: ME, cursor: null, selection: ['a', 'b'] }],
        ['a card on a board', 'stickies', { user: ME, selection: ['card'] }],
        ['a cell in a sheet', 'sheets', { user: ME, selection: { sheetId: 's', r: 1, c: 2 } }],
        ['a cursor in a shape the type has no rule for', 'stickies', { user: ME, cursor: { column: 'c', at: 0.5 } }],
        ['a field no rule knows', 'doc', { user: ME, cursor: null, view: { at: IN_TEXT, offset: -0.2 } }],
    ])('%s', (_label, type, state) => {
        expect(isAwarenessState(JSON.parse(JSON.stringify(state)), type, ME.userId)).toBe(true);
    });
});

describe('a state no editor sends is refused', () => {
    test.each<[string, DriveCollabType, unknown]>([
        ['no object', 'sheets', 7],
        ['a user that is no object', 'doc', { user: 7 }],
        ['a name that is no text', 'sheets', { user: { ...ME, name: {} } }],
        ['a color that is no text', 'doc', { user: { ...ME, color: { toString: 1 } } }],
        [
            'a color with more style behind it',
            'doc',
            { user: { ...ME, color: '#123456; background: url(//evil.test)' } },
        ],
        ['a doc cursor that is no object', 'doc', { user: ME, cursor: 7 }],
        ['a pointer in a doc', 'doc', { user: ME, cursor: { x: 1, y: 2 } }],
        ['a doc cursor without a head', 'doc', { user: ME, cursor: { anchor: IN_TEXT } }],
        ['a position that is null', 'doc', anchorOf(null)],
        ['a position that is no object', 'doc', anchorOf(1)],
        ['a position that points at nothing', 'doc', anchorOf({ type: null, tname: null, item: null, assoc: 0 })],
        ['a position with a number for a name', 'doc', anchorOf({ tname: 5 })],
        ['a position with a text for a type', 'doc', anchorOf({ type: 'x' })],
        ['a position with a text for an item', 'doc', anchorOf({ ...IN_TEXT, item: 'x' })],
        ['an id without a client', 'doc', anchorOf({ item: { clock: 0 } })],
        ['an id with a text for a clock', 'doc', anchorOf({ item: { client: 7, clock: 'x' } })],
        ['an id with a clock below 0', 'doc', anchorOf({ item: { client: 7, clock: -1 } })],
        ['an id with half a clock', 'doc', anchorOf({ item: { client: 7, clock: 0.5 } })],
        ['a side that is no number', 'doc', anchorOf({ ...AT_START, assoc: { toString: 1 } })],
        ['a text cursor on a drawing', 'vector', { user: ME, cursor: { anchor: IN_TEXT, head: IN_TEXT } }],
        ['a pointer without numbers', 'slides', { user: ME, cursor: { x: {}, y: 1 } }],
        ['a pointer without a height', 'vector', { user: ME, cursor: { x: 1 } }],
        ['a selection that is no list, on a slide', 'slides', { user: ME, selection: { a: 1 } }],
        ['a selection that is no list, on a board', 'stickies', { user: ME, selection: 7 }],
        ['a selection of no ids', 'vector', { user: ME, selection: [{}] }],
        ['a selection with an id twice', 'vector', { user: ME, selection: ['a', 'b', 'a'] }],
    ])('%s', (_label, type, state) => {
        expect(isAwarenessState(JSON.parse(JSON.stringify(state)), type, ME.userId)).toBe(false);
    });
});
