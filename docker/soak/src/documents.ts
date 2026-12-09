// The soak's Documents domain. Its seed makes one document of each collab type on the team's S3 drive, which every
// user edits, one in each user's own drive shared with a ring neighbour, and a canary document per user. An edit opens
// a collab tab, writes one marker at a time through lib's own writer for the type, such as a Sheets batch or a Docs
// paragraph, and believes a marker acknowledged once the server's state holds it; a tab it drops before the answer
// leaves the marker uncertain. The final check reads every document through a fresh tab, its stored state and the
// owner's search, and a workbook's snapshot once the server folded its log; an acknowledged marker missing is a
// LOST_EDIT. run.ts makes it with makeDocuments and runs its op in each user's loop.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JSONContent } from '@tiptap/core';
import { getSchema } from '@tiptap/core';
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import { getItemMapRoot, writeCardToDoc } from '@workspace/lib/collab/yjs-utils';
import { getDocExtensions } from '@workspace/lib/docs/eigendoc';
import { decodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch } from '@workspace/lib/sheets/ops';
import { readBatch } from '@workspace/lib/sheets/ops-validate';
import { batchLog, readBatches, readSheetsSnapshotJson } from '@workspace/lib/sheets/yjs-state';
import type { DriveCollabType } from '@workspace/lib/types/drive';
import {
    DRIVE_TYPE_DOC,
    DRIVE_TYPE_SHEETS,
    DRIVE_TYPE_SLIDES,
    DRIVE_TYPE_STICKIES,
    DRIVE_TYPE_VECTOR,
} from '@workspace/lib/types/drive';
import { generateKeyBetween } from '@workspace/lib/vector/fractional-index';
import { SLIDES_STYLE_DEFAULTS, VECTOR_STYLE_DEFAULTS } from '@workspace/lib/vector/kinds/kind';
import { readVectorFromDoc } from '@workspace/lib/vector/read-vector';
import { newFrameId, topmostIndex, writeElementInDoc, writeFrameInDoc } from '@workspace/lib/vector/write-vector';
import * as Y from 'yjs';
import type { DocAt, Outcome } from './collab';
import { openTab } from './collab';
import type { CanaryToken, Domain, OpSpec, Problem, Run, User } from './lib';
import { canaryToken, judge, said, say, teamDrive } from './lib';

export const DOCUMENT_TYPES: readonly DriveCollabType[] = [
    DRIVE_TYPE_SHEETS,
    DRIVE_TYPE_VECTOR,
    DRIVE_TYPE_SLIDES,
    DRIVE_TYPE_DOC,
    DRIVE_TYPE_STICKIES,
];

export type Mark = { by: number; acked: boolean };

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
    markers: Record<string, Mark>;
};

const MARKER = /\b(?:dm\d+x\d+|cnry[0-9a-f]{16})\b/g;
// A workbook with no snapshot yet is the blank book: generation 0 and this one sheet.
const BLANK_BOOK = { g: 0, sheets: [{ id: 'sheet-1' }] };
// The day line a Sheets clock counts from, where 25,569 is 1970-01-01.
const EPOCH_SERIAL = 25_569;
const DROP_SHARE = 0.1;
const STATE_RETRY_MS = 5000;
// The linger after the last tab leaves, then the fold.
const FOLD_WAIT_MS = 5 * 60_000;
const SEARCH_SAMPLE = 3;

let docSchema: ReturnType<typeof getSchema> | undefined;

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
            docSchema ??= getSchema(getDocExtensions());
            const schema = docSchema;
            const fragment = doc.getXmlFragment('default');
            const body: JSONContent = yXmlFragmentToProsemirrorJSON(fragment);
            const paragraph = { type: 'paragraph', content: [{ type: 'text', text: marker }] };
            const json = { ...body, content: [...(body.content ?? []), paragraph] };
            doc.transact(() => prosemirrorJSONToYXmlFragment(schema, json, fragment));
            return;
        }
        case DRIVE_TYPE_STICKIES:
            writeCardToDoc(doc, 'tasks', { id: `task-${marker}`, title: marker, description: '', chatName: '' });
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
            return JSON.stringify(getItemMapRoot(doc, 'tasks').toJSON());
    }
}

// An acknowledged marker missing is a LOST_EDIT; a marker nobody wrote is named too. Uncertain markers count once, in
// uncertainOf.
export function compare(b: DocBelief, found: ReadonlySet<string>, where: string): Problem[] {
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

export function uncertainOf(b: DocBelief): Problem[] {
    return Object.entries(b.markers)
        .filter(([, mark]) => !mark.acked)
        .map(([marker]) => ({ what: 'uncertain', detail: `${b.key} ${marker}` }));
}

type DocumentsState = { counter: number; docs: DocBelief[]; canaries: CanaryToken[] };

export function makeDocuments(run: Run): Domain {
    const file = join(run.dir, 'documents.json');
    const state: DocumentsState = existsSync(file)
        ? JSON.parse(readFileSync(file, 'utf8'))
        : { counter: 0, docs: [], canaries: [] };
    const spec = (b: DocBelief, op: string, n = 1): OpSpec => ({
        domain: 'documents',
        op: `${b.type} ${op}`,
        from: Date.now(),
        n,
        s3: b.s3,
    });
    const statePath = (at: DocAt) => `/collab/${at.ownerId}/${at.mountId}/${at.pathId}/state`;

    async function edit(user: User): Promise<void> {
        const b = user.tools.pick(state.docs.filter((d) => d.writers.includes(user.i)));
        const drop = user.tools.rand() < DROP_SHARE;
        const n = user.tools.int(1, 3);
        const op = spec(b, drop ? 'edit dropped' : 'edit', n);
        const tab = await openTab(user, b.at);
        if ('failed' in tab) {
            await judge(run, user, op, { status: 0, error: tab.failed });
            return;
        }
        let outcome: Outcome = 'acked';
        for (let k = 0; k < n && outcome === 'acked'; k++) {
            const count = ++state.counter;
            const marker = `dm${user.i}x${count}`;
            b.markers[marker] = { by: user.i, acked: false };
            outcome = await tab.write((doc) => writeMarker(b, doc, marker, count), !(drop && k === n - 1));
            b.markers[marker].acked = outcome === 'acked';
        }
        tab.close();
        const ok = outcome === 'acked' || outcome === 'sent';
        await judge(run, user, op, ok ? { status: 200, error: null } : { status: 0, error: outcome });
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
        const answer = await user.api
            .drive({ ownerId: spot.ownerId })({ mountId: spot.mountId })
            .folder({ pathId: spot.parent })
            .create({ type })
            .post({ fileName: `soak ${key}` });
        if (answer.data === null) throw new Error(`create ${key}: ${answer.status} ${await said(answer)}`);
        const at = { ownerId: spot.ownerId, mountId: spot.mountId, pathId: answer.data.id };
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
            const root = await user.api.drive({ ownerId: user.id })({ mountId: 'default' }).root.get();
            if (root.data === null) throw new Error(`u${user.i}'s root: ${root.status} ${await said(root)}`);
            const own = { ownerId: user.id, mountId: 'default', parent: root.data.id, s3: false };
            const j = (user.i + 1) % run.users.length;
            const type = DOCUMENT_TYPES[user.i % DOCUMENT_TYPES.length];
            const shared = await create(user, own, type, `u${user.i} ${type} shared`, {
                writers: [user.i, j],
                reader: user.i,
            });
            const acl = await user.api
                .drive({ ownerId: user.id })({ mountId: 'default' })
                .path({ pathId: shared.at.pathId })
                .acl.put({ add: [{ id: run.users[j].id, read: true, write: true }] });
            if (acl.data === null) throw new Error(`share ${shared.key} to u${j}: ${acl.status} ${await said(acl)}`);
            state.docs.push(shared);

            const token = canaryToken(user);
            const canaryType = DOCUMENT_TYPES[(user.i + 1) % DOCUMENT_TYPES.length];
            const canary = await create(user, own, canaryType, `u${user.i} ${canaryType} canary`, {
                writers: [],
                reader: user.i,
            });
            await seedWrite(user, canary, (doc) => writeMarker(canary, doc, token, 0));
            canary.markers[token] = { by: user.i, acked: true };
            state.docs.push(canary);
            const { pathId } = canary.at;
            const paths = [
                statePath(canary.at),
                `/drive/${user.id}/default/path/${pathId}`,
                `/drive/${user.id}/default/file/${pathId}`,
            ];
            state.canaries.push({ token, owner: user.i, searchable: true, paths });
        }
        save();
        say(`documents seeded: ${state.docs.length} documents, ${state.canaries.length} canaries`);
    }

    function save(): void {
        writeFileSync(file, JSON.stringify(state));
    }

    // The stored state as a fresh Y.Doc; a full transform queue answers 503 until it has room.
    async function stored(b: DocBelief, deadline: number): Promise<Y.Doc | Problem> {
        for (;;) {
            const answer = await run.users[b.reader].fetch(statePath(b.at));
            if (answer.status === 200) {
                const doc = new Y.Doc();
                Y.applyUpdate(doc, new Uint8Array(await answer.arrayBuffer()));
                return doc;
            }
            if (answer.status !== 503 || Date.now() > deadline)
                return { what: 'documents read', detail: `${b.key} state → ${answer.status} ${await said(answer)}` };
            await Bun.sleep(STATE_RETRY_MS);
        }
    }

    async function finalDoc(b: DocBelief): Promise<Problem[]> {
        const problems = uncertainOf(b);
        const tab = await openTab(run.users[b.reader], b.at);
        if ('failed' in tab) problems.push({ what: 'documents read', detail: `${b.key} tab ${tab.failed}` });
        else {
            problems.push(...compare(b, markersIn(readDocument(b.type, tab.doc)), 'fresh tab'));
            tab.close();
        }
        const doc = await stored(b, Date.now() + FOLD_WAIT_MS);
        if (doc instanceof Y.Doc) problems.push(...compare(b, markersIn(readDocument(b.type, doc)), 'stored state'));
        else problems.push(doc);
        return problems;
    }

    // The server folds a workbook's log into its snapshot a linger after the last tab leaves.
    async function folded(b: DocBelief): Promise<Problem[]> {
        const deadline = Date.now() + FOLD_WAIT_MS;
        for (;;) {
            const doc = await stored(b, deadline);
            if (!(doc instanceof Y.Doc)) return [doc];
            const left = batchLog(doc).length;
            if (left === 0) return compare(b, markersIn(readDocument(b.type, doc, true)), 'folded snapshot');
            if (Date.now() > deadline)
                return [{ what: 'sheets fold', detail: `${b.key}: ${left} batches still in the log` }];
            await Bun.sleep(STATE_RETRY_MS * 2);
        }
    }

    // The reader's search finds the last few acknowledged markers of each document, by the readers export uses.
    async function searched(b: DocBelief, deadline: number): Promise<Problem[]> {
        const reader = run.users[b.reader];
        const sample = Object.keys(b.markers)
            .filter((marker) => b.markers[marker].acked)
            .slice(-SEARCH_SAMPLE);
        const problems: Problem[] = [];
        for (const marker of sample) {
            for (;;) {
                const answer = await reader.api
                    .search({ ownerId: reader.id })
                    .get({ query: { q: marker, teams: '1', limit: 50 } });
                if (answer.data?.file.some((path) => path.id === b.at.pathId)) break;
                if (Date.now() > deadline) {
                    const detail = `${b.key}: u${b.reader}'s search for ${marker} → ${answer.status} ${await said(answer)}`;
                    problems.push({ what: 'document search', detail });
                    break;
                }
                await Bun.sleep(STATE_RETRY_MS);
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
        save();
        return problems;
    }

    return {
        name: 'documents',
        weight: 15,
        seed,
        ops: [{ name: 'edit', weight: 1, run: edit }],
        canaryTokens: () => state.canaries,
        final,
        save,
    };
}
