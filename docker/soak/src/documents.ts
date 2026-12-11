// The soak's Documents domain: one document of each collab type on the team's S3 drive, one per user shared with a
// ring neighbour, and a canary per user. An edit writes markers through a collab tab with lib's own writer for the
// type, such as a Sheets batch, and a marker the server acknowledged is believed; a dropped tab leaves it uncertain.
// An owner also revokes the neighbour while its tab is open, which must then have no edit acknowledged and close
// soon, then shares again. The final check reads each document through a fresh tab, its stored state, its reader's
// search and a workbook's folded snapshot; an acknowledged marker missing is a LOST_EDIT. Then every share is revoked
// and gets a canary token written in.

import type { JSONContent } from '@tiptap/core';
import { getSchema } from '@tiptap/core';
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import { getItemMapRoot, writeCardToDoc } from '@workspace/lib/collab/yjs-utils';
import { COLLAB_ACCESS_LOST_CLOSE } from '@workspace/lib/constants/collab';
import { getDocExtensions } from '@workspace/lib/docs/eigendoc';
import { decodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch } from '@workspace/lib/sheets/ops';
import { readBatch } from '@workspace/lib/sheets/ops-validate';
import { batchLog, readBatches, readSheetsSnapshotJson } from '@workspace/lib/sheets/yjs-state';
import { commentMapName } from '@workspace/lib/types/comments';
import type { DriveCollabType } from '@workspace/lib/types/drive';
import {
    DRIVE_TYPE_DOC,
    DRIVE_TYPE_SHEETS,
    DRIVE_TYPE_SLIDES,
    DRIVE_TYPE_STICKIES,
    DRIVE_TYPE_VECTOR,
} from '@workspace/lib/types/drive';
import type { DriveACL } from '@workspace/lib/types/drive-access';
import { DEFAULT_MOUNT_ID } from '@workspace/lib/types/mount';
import { generateKeyBetween } from '@workspace/lib/vector/fractional-index';
import { SLIDES_STYLE_DEFAULTS, VECTOR_STYLE_DEFAULTS } from '@workspace/lib/vector/kinds/kind';
import { readVectorFromDoc } from '@workspace/lib/vector/read-vector';
import { newFrameId, topmostIndex, writeElementInDoc, writeFrameInDoc } from '@workspace/lib/vector/write-vector';
import { BLANK_SHEET_ID } from '@workspace/sheet/engine';
import * as Y from 'yjs';
import type { AccessChange, ShareLevel } from './access';
import { changeGrant, expectedAccess, levelIn, setGrant, settleGrant } from './access';
import { must, said } from './client';
import type { DocAt, Ended, Outcome, Tab } from './collab';
import { openTab } from './collab';
import type { CanaryToken, Domain, OpClass, OpSpec, Problem, Run, User } from './lib';
import {
    CANARY_TOKEN,
    canaryToken,
    inChaos,
    judge,
    ownRoot,
    persisted,
    poll,
    record,
    say,
    searchFor,
    teamDrive,
    UNCERTAIN,
} from './lib';

export const DOCUMENT_TYPES: readonly DriveCollabType[] = [
    DRIVE_TYPE_SHEETS,
    DRIVE_TYPE_VECTOR,
    DRIVE_TYPE_SLIDES,
    DRIVE_TYPE_DOC,
    DRIVE_TYPE_STICKIES,
];

type DocMark = { by: number; acked: boolean };

export type DocBelief = {
    key: string;
    type: DriveCollabType;
    at: DocAt;
    s3: boolean;
    writers: number[];
    // The user whose fresh tab and search read it at the end.
    reader: number;
    // The frame a Vector or Slides marker sits in.
    frameId: string;
    markers: Record<string, DocMark>;
    // On a document its owner shares, the neighbour it is shared with and every change to that share.
    grant?: { grantee: number; access: AccessChange<ShareLevel>[] };
};

const MARKER = new RegExp(`\\bdm\\d+x\\d+\\b|${CANARY_TOKEN.source}`, 'g');
// A workbook with no snapshot yet is the blank book: generation 0 and its one sheet.
const BLANK_BOOK = { g: 0, sheets: [{ id: BLANK_SHEET_ID }] };
// The day line a Sheets clock counts from, where 25,569 is 1970-01-01.
const EPOCH_SERIAL = 25_569;
const DROP_SHARE = 0.1;
const STATE_RETRY_MS = 5000;
// The linger after the last tab leaves, then the fold.
const FOLD_WAIT_MS = 5 * 60_000;
const SEARCH_SAMPLE = 3;
// An open tab learns of a revoke on its socket's 15-second keepalive; the rest is room for the check itself.
export const REVOKED_CLOSE_MS = 25_000;

const DOC_SCHEMA = getSchema(getDocExtensions());

export function markersIn(text: string): Set<string> {
    return new Set(text.match(MARKER));
}

// One marker through the type's own writer, in one transaction. `n` is the marker's number, unique in the run, which
// gives a Sheets marker its own row.
export function writeMarker(b: Pick<DocBelief, 'type' | 'frameId'>, doc: Y.Doc, marker: string, n: number): void {
    switch (b.type) {
        case DRIVE_TYPE_SHEETS:
            batchLog(doc).push([sheetsBatch(doc, marker, n)]);
            return;
        case DRIVE_TYPE_VECTOR:
        case DRIVE_TYPE_SLIDES: {
            const index = generateKeyBetween(topmostIndex(doc.getMap('elements')), null);
            const style = b.type === DRIVE_TYPE_SLIDES ? SLIDES_STYLE_DEFAULTS : VECTOR_STYLE_DEFAULTS;
            const html = `<p>${marker}</p>`;
            const box = { x: 40, y: 40 + (n % 20) * 48, width: 480, height: 40 };
            writeElementInDoc(doc, { type: 'rectangle', frameId: b.frameId, html, ...box }, index, style);
            return;
        }
        case DRIVE_TYPE_DOC: {
            const fragment = doc.getXmlFragment('default');
            const body: JSONContent = yXmlFragmentToProsemirrorJSON(fragment);
            const paragraph = { type: 'paragraph', content: [{ type: 'text', text: marker }] };
            const json = { ...body, content: [...(body.content ?? []), paragraph] };
            doc.transact(() => prosemirrorJSONToYXmlFragment(DOC_SCHEMA, json, fragment));
            return;
        }
        case DRIVE_TYPE_STICKIES:
            writeCardToDoc(doc, commentMapName(b.type), {
                id: `task-${marker}`,
                title: marker,
                description: '',
                chatName: '',
            });
    }
}

// One input batch on the workbook's generation and first sheet, as an editor tab builds it, checked by the door every
// reader of the log uses.
export function sheetsBatch(doc: Y.Doc, marker: string, n: number): string {
    const snapshot = readSheetsSnapshotJson(doc);
    const book = snapshot === undefined ? BLANK_BOOK : decodeBook(snapshot);
    if (book === null) throw new Error('the workbook snapshot does not decode');
    const now = EPOCH_SERIAL + Date.now() / 86_400_000;
    const batch: Batch = {
        g: book.g,
        now,
        seed: n,
        ops: [{ kind: 'input', sheet: book.sheets[0].id, cells: [[n, 0, { v: marker }]] }],
    };
    const text = JSON.stringify(batch);
    if (readBatch(text) === null) throw new Error(`readBatch refuses the batch of ${marker}`);
    return text;
}

// What the type's reader shows of a document, as text to find markers in. A workbook's log counts unless only its
// folded snapshot is asked for.
export function readDocument(type: DriveCollabType, doc: Y.Doc, snapshotOnly = false): string {
    switch (type) {
        case DRIVE_TYPE_SHEETS: {
            const snapshot = readSheetsSnapshotJson(doc);
            const sheets = snapshot === undefined ? [] : (decodeBook(snapshot)?.sheets ?? 'unreadable');
            return JSON.stringify([sheets, snapshotOnly ? [] : readBatches(doc)]);
        }
        case DRIVE_TYPE_VECTOR:
        case DRIVE_TYPE_SLIDES:
            return JSON.stringify(readVectorFromDoc(doc).elements);
        case DRIVE_TYPE_DOC:
            return JSON.stringify(yXmlFragmentToProsemirrorJSON(doc.getXmlFragment('default')));
        case DRIVE_TYPE_STICKIES:
            return JSON.stringify(getItemMapRoot(doc, commentMapName(type)).toJSON());
    }
}

// An acknowledged marker missing is a LOST_EDIT; a marker nobody wrote is named too. Uncertain markers count once, in
// uncertainOf.
export function compareDocument(b: DocBelief, found: ReadonlySet<string>, where: string): Problem[] {
    const problems: Problem[] = [];
    for (const [marker, mark] of Object.entries(b.markers)) {
        if (mark.acked && !found.has(marker))
            problems.push({
                what: 'LOST_EDIT',
                detail: `${b.key} ${where}: ${marker} by u${mark.by} acknowledged, missing`,
            });
    }
    for (const marker of found) {
        if (!(marker in b.markers))
            problems.push({ what: 'document markers', detail: `${b.key} ${where}: ${marker} never written` });
    }
    return problems;
}

// What is wrong with how an ex-grantee's open tab closed after the revoke answered, or null: it must close as access
// lost, within REVOKED_CLOSE_MS; null for `ended` is a tab still open then.
export function revokedClose(ended: Pick<Ended, 'code' | 'at'> | null, revokedAt: number): string | null {
    if (ended === null) return `still open ${REVOKED_CLOSE_MS} ms after the revoke`;
    if (ended.code !== COLLAB_ACCESS_LOST_CLOSE) return `closed ${ended.code}, not as access lost`;
    const after = ended.at - revokedAt;
    return after > REVOKED_CLOSE_MS ? `closed as access lost ${after} ms after the revoke` : null;
}

export function uncertainOf(b: DocBelief): Problem[] {
    return Object.entries(b.markers)
        .filter(([, mark]) => !mark.acked)
        .map(([marker]) => ({ what: UNCERTAIN, detail: `${b.key} ${marker}` }));
}

type DocumentsState = { counter: number; docs: DocBelief[]; canaries: CanaryToken[] };

export function makeDocuments(run: Run): Domain {
    const { state, save } = persisted<DocumentsState>(run, 'documents', () => ({ counter: 0, docs: [], canaries: [] }));
    const spec = (b: DocBelief, op: string, n = 1): OpSpec => ({
        domain: 'documents',
        op: `${b.type} ${op}`,
        from: Date.now(),
        n,
        s3: b.s3,
    });
    const statePath = (at: DocAt) => `/collab/${at.ownerId}/${at.mountId}/${at.pathId}/state`;

    // What a grantee's op on a shared document may count on through its span; undefined for its owner or a team's
    // document, and a read-only level, which no op gives, judged as none, since an edit writes.
    const grantAccess = (b: DocBelief, user: User, op: OpSpec) => {
        if (b.grant?.grantee !== user.i) return undefined;
        const level = expectedAccess(b.grant.access, { from: op.from, to: Date.now() }, run.windows);
        return level === 'r' ? 'none' : level;
    };

    async function edit(user: User): Promise<void> {
        const b = user.tools.pick(state.docs.filter((d) => d.writers.includes(user.i)));
        const drop = user.tools.rand() < DROP_SHARE;
        const n = user.tools.int(1, 3);
        const op = spec(b, drop ? 'edit dropped' : 'edit', n);
        const tab = await openTab(user, b.at);
        if ('failed' in tab) {
            await judge(run, user, op, { status: tab.status, error: tab.failed }, grantAccess(b, user, op));
            return;
        }
        if (grantAccess(b, user, op) === 'none') {
            tab.close();
            await judge(run, user, op, { status: 200, error: null }, 'none');
            return;
        }
        let outcome: Outcome = 'acked';
        for (let k = 0; k < n && outcome === 'acked'; k++) {
            outcome = await writeOne(user, b, tab, !(drop && k === n - 1));
        }
        tab.close();
        await judge(run, user, op, await answerOf(tab, outcome), grantAccess(b, user, op));
    }

    // A tab the server closed answers with the status its close code stands for, such as a 403 for access lost.
    async function answerOf(tab: Tab, outcome: Outcome) {
        if (outcome === 'acked' || outcome === 'sent') return { status: 200, error: null };
        return { status: outcome === 'closed' ? (await tab.ended).status : 0, error: outcome };
    }

    // One marker, believed once the server acknowledged it.
    async function writeOne(user: User, b: DocBelief, tab: Tab, wait: boolean): Promise<Outcome> {
        const count = ++state.counter;
        const marker = `dm${user.i}x${count}`;
        b.markers[marker] = { by: user.i, acked: false };
        const outcome = await tab.write((doc) => writeMarker(b, doc, marker, count), wait);
        b.markers[marker].acked = outcome === 'acked';
        return outcome;
    }

    // The owner revokes its neighbour while the neighbour's tab is open, after a marker the neighbour wrote, which
    // stays believed. A change the tab sends after the revoke answered must never be acknowledged or found, and the
    // tab must close soon; what it reads meanwhile is allowed. Then the owner shares again.
    async function revokeOpen(user: User): Promise<void> {
        const b = user.tools.pick(state.docs.filter((d) => d.grant !== undefined && d.reader === user.i));
        if (!b.grant) return;
        const { access } = b.grant;
        const grantee = run.users[b.grant.grantee];
        const levelOf = (acl: readonly DriveACL[] | null) => levelIn(acl, grantee.id);
        const settled = () => settleGrant(run, user, spec(b, 'grant read'), b.at, access, levelOf);
        if (access.at(-1)?.level === 'unknown' && !(await settled())) return;
        const now = Date.now();
        if (expectedAccess(access, { from: now, to: now }, run.windows) !== 'rw') {
            await changeGrant(run, user, spec(b, 'grant rw'), b.at, grantee, access, 'rw');
            return;
        }
        const op = spec(b, 'revoke open');
        const tab = await openTab(grantee, b.at);
        if ('failed' in tab) {
            await judge(run, grantee, op, { status: tab.status, error: tab.failed }, grantAccess(b, grantee, op));
            return;
        }
        const before = await writeOne(grantee, b, tab, true);
        if ((await judge(run, grantee, op, await answerOf(tab, before), grantAccess(b, grantee, op))) !== 'ok') {
            tab.close();
            return;
        }
        const revoked = await changeGrant(run, user, spec(b, 'grant none'), b.at, grantee, access, 'none');
        if (revoked.level === 'unknown') {
            tab.close();
            return;
        }
        await writeAfterRevoke(grantee, b, tab);
        const deadline = Bun.sleep(Math.max(0, revoked.to + REVOKED_CLOSE_MS - Date.now())).then(() => null);
        const ended = await Promise.race([tab.ended, deadline]);
        tab.close();
        const problem = revokedClose(ended, revoked.to);
        const closing = { ...spec(b, 'revoked close'), from: revoked.to };
        const cls: OpClass =
            problem === null
                ? 'ok'
                : inChaos({ ...closing, to: Date.now(), s3: b.s3 }, run.windows)
                  ? 'chaos'
                  : 'FAIL_OUTCOME';
        record(run, grantee, closing, { status: ended?.status ?? 0, cls, detail: problem ?? undefined });
        await changeGrant(run, user, spec(b, 'grant rw'), b.at, grantee, access, 'rw');
    }

    // Its marker is believed only if the server wrongly acknowledged it, so a copy found at the end is one never
    // written.
    async function writeAfterRevoke(grantee: User, b: DocBelief, tab: Tab): Promise<void> {
        const op = spec(b, 'revoked write');
        const count = ++state.counter;
        const marker = `dm${grantee.i}x${count}`;
        const outcome = await tab.write((doc) => writeMarker(b, doc, marker, count), true);
        if (outcome !== 'acked') {
            const { status } = await answerOf(tab, outcome);
            record(run, grantee, op, { status, cls: 'refused', detail: outcome });
            return;
        }
        b.markers[marker] = { by: grantee.i, acked: true };
        const detail = `${b.key}: ${marker} acknowledged after the revoke answered`;
        record(run, grantee, op, { status: 200, cls: 'FAIL_OUTCOME', detail });
    }

    // A write the seed needs, such as a slide's frame or a canary's token, must be acknowledged.
    async function seedWrite(user: User, b: DocBelief, change: (doc: Y.Doc) => void): Promise<void> {
        const tab = await openTab(user, b.at);
        if ('failed' in tab) throw new Error(`${b.key}: the seed's tab ${tab.failed}`);
        const outcome = await tab.write(change, true);
        tab.close();
        if (outcome !== 'acked') throw new Error(`${b.key}: the seed's write ${outcome}`);
    }

    async function create(
        user: User,
        spot: { ownerId: string; mountId: string; parent: string; s3: boolean },
        type: DriveCollabType,
        key: string,
        roles: Pick<DocBelief, 'writers' | 'reader'>,
    ): Promise<DocBelief> {
        const folder = user.api
            .drive({ ownerId: spot.ownerId })({ mountId: spot.mountId })
            .folder({ pathId: spot.parent });
        const made = await must(`create ${key}`, folder.create({ type }).post({ fileName: `soak ${key}` }));
        const at = { ownerId: spot.ownerId, mountId: spot.mountId, pathId: made.id };
        const b: DocBelief = { key, type, at, s3: spot.s3, ...roles, frameId: '', markers: {} };
        if (type === DRIVE_TYPE_VECTOR || type === DRIVE_TYPE_SLIDES) {
            b.frameId = newFrameId();
            await seedWrite(user, b, (doc) =>
                writeFrameInDoc(doc, { id: b.frameId, index: generateKeyBetween(null, null) }),
            );
        }
        return b;
    }

    async function seed(): Promise<void> {
        const team = await teamDrive(run.users[0]);
        const everyone = run.users.map((u) => u.i);
        const onTeam = { ownerId: team.ownerId, mountId: team.mountId, parent: team.rootId, s3: true };
        for (const type of DOCUMENT_TYPES) {
            state.docs.push(await create(run.users[0], onTeam, type, `team ${type}`, { writers: everyone, reader: 0 }));
        }
        for (const user of run.users) {
            const own = { ownerId: user.id, mountId: DEFAULT_MOUNT_ID, parent: await ownRoot(user), s3: false };
            const j = (user.i + 1) % run.users.length;
            const type = DOCUMENT_TYPES[user.i % DOCUMENT_TYPES.length];
            const shared = await create(user, own, type, `u${user.i} ${type} shared`, {
                writers: [user.i, j],
                reader: user.i,
            });
            shared.grant = { grantee: j, access: [] };
            await setGrant(user, shared.at, run.users[j], shared.grant.access, 'rw');
            state.docs.push(shared);

            const token = canaryToken(user);
            const canaryType = DOCUMENT_TYPES[(user.i + 1) % DOCUMENT_TYPES.length];
            // The token in its name, so its drive paths answer its owner with it.
            const canary = await create(user, own, canaryType, `u${user.i} ${canaryType} canary ${token}`, {
                writers: [],
                reader: user.i,
            });
            await seedWrite(user, canary, (doc) => writeMarker(canary, doc, token, 0));
            canary.markers[token] = { by: user.i, acked: true };
            state.docs.push(canary);
            const { pathId } = canary.at;
            const paths = [
                statePath(canary.at),
                `/drive/${user.id}/${DEFAULT_MOUNT_ID}/path/${pathId}`,
                `/drive/${user.id}/${DEFAULT_MOUNT_ID}/file/${pathId}`,
            ];
            state.canaries.push({ token, owner: user.i, searchable: true, team: false, paths });
        }
        save();
        say(`documents seeded: ${state.docs.length} documents, ${state.canaries.length} canaries`);
    }

    // The stored state as a fresh Y.Doc; a full transform queue answers 503 until it has room.
    async function stored(b: DocBelief, deadline: number): Promise<Y.Doc | Problem> {
        const read = () => run.users[b.reader].fetch(statePath(b.at));
        const answer = await poll(deadline, STATE_RETRY_MS, read, (a) => a.status !== 503);
        if (answer.status !== 200)
            return { what: 'documents read', detail: `${b.key} state → ${answer.status} ${await said(answer)}` };
        const doc = new Y.Doc();
        Y.applyUpdate(doc, new Uint8Array(await answer.arrayBuffer()));
        return doc;
    }

    async function finalDoc(b: DocBelief): Promise<Problem[]> {
        const problems = uncertainOf(b);
        const tab = await openTab(run.users[b.reader], b.at);
        if ('failed' in tab) problems.push({ what: 'documents read', detail: `${b.key} tab ${tab.failed}` });
        else {
            problems.push(...compareDocument(b, markersIn(readDocument(b.type, tab.doc)), 'fresh tab'));
            tab.close();
        }
        const doc = await stored(b, Date.now() + FOLD_WAIT_MS);
        if (doc instanceof Y.Doc)
            problems.push(...compareDocument(b, markersIn(readDocument(b.type, doc)), 'stored state'));
        else problems.push(doc);
        return problems;
    }

    // The server folds a workbook's log into its snapshot a linger after the last tab leaves.
    async function folded(b: DocBelief): Promise<Problem[]> {
        const deadline = Date.now() + FOLD_WAIT_MS;
        const isFolded = (doc: Y.Doc | Problem) => !(doc instanceof Y.Doc) || batchLog(doc).length === 0;
        const doc = await poll(deadline, STATE_RETRY_MS * 2, () => stored(b, deadline), isFolded);
        if (!(doc instanceof Y.Doc)) return [doc];
        const left = batchLog(doc).length;
        if (left > 0) return [{ what: 'sheets fold', detail: `${b.key}: ${left} batches still in the log` }];
        return compareDocument(b, markersIn(readDocument(b.type, doc, true)), 'folded snapshot');
    }

    // The reader's search finds the last few acknowledged markers of each document, by the readers export uses.
    async function searched(b: DocBelief, deadline: number): Promise<Problem[]> {
        const reader = run.users[b.reader];
        const sample = Object.keys(b.markers)
            .filter((marker) => b.markers[marker].acked)
            .slice(-SEARCH_SAMPLE);
        const problems: Problem[] = [];
        const holds = (answer: Awaited<ReturnType<typeof searchFor>>) =>
            answer.data?.file.some((path) => path.id === b.at.pathId) ?? false;
        for (const marker of sample) {
            const answer = await poll(deadline, STATE_RETRY_MS, () => searchFor(reader, marker), holds);
            if (!holds(answer)) {
                const detail = `${b.key}: u${b.reader}'s search for ${marker} → ${answer.status} ${await said(answer)}`;
                problems.push({ what: 'document search', detail });
            }
        }
        return problems;
    }

    async function final(): Promise<Problem[]> {
        const problems = (await Promise.all(state.docs.map(finalDoc))).flat();
        const sheets = state.docs.filter((b) => b.type === DRIVE_TYPE_SHEETS);
        problems.push(...(await Promise.all(sheets.map(folded))).flat());
        const deadline = Date.now() + run.knobs.searchSettleS * 1000;
        problems.push(...(await Promise.all(state.docs.map((b) => searched(b, deadline)))).flat());
        return problems;
    }

    // Each shared document goes to none for good and gets a canary token written in by its owner, which only the
    // stored state shows, as the document's name holds none.
    async function revokeAll(): Promise<void> {
        for (const b of state.docs) {
            if (!b.grant) continue;
            const owner = run.users[b.reader];
            const grantee = run.users[b.grant.grantee];
            await setGrant(owner, b.at, grantee, b.grant.access, 'none');
            const token = canaryToken(owner);
            const count = ++state.counter;
            await seedWrite(owner, b, (doc) => writeMarker(b, doc, token, count));
            b.markers[token] = { by: owner.i, acked: true };
            state.canaries.push({ token, owner: owner.i, searchable: false, team: false, paths: [statePath(b.at)] });
        }
        save();
    }

    return {
        name: 'documents',
        weight: 15,
        seed,
        ops: [
            { name: 'edit', weight: 10, run: edit },
            { name: 'revokeOpen', weight: 1, run: revokeOpen },
        ],
        canaryTokens: () => state.canaries,
        final,
        revokeAll,
        save,
    };
}
