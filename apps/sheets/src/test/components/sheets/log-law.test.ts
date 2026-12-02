// THE LOG LAW (L1). Three tabs, each a real Y.Doc with the worker's log over a real workbook, and the main thread and
// the worker as two queues, so every message is late. Updates between the tabs are delayed and reordered, a server
// folds the log into the snapshot now and then, and each tab edits, undoes and redoes against the book its worker
// holds, and sorts, which its worker builds over the computed book. Whenever a tab is quiet its book reads as a fresh
// load of its own document, and once everything has arrived all documents and all books are the same. A tab keeps the
// Session's rules: with the hold, its own edits wait behind a press and a second press is ignored; without, the worker
// meets its own entries late. While a sort waits its own edits are refused and a press or a second sort is ignored.
// A tab holds a gesture now and then, as a slider's drag does, and the edits made in it join one undo step.

import { describe, expect, test } from 'bun:test';
import { batchLog, readEntry, readSheetsSnapshotJson, sheetsStateMap, writeBookSnapshot } from '@workspace/lib/sheets';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch, Op } from '@workspace/lib/sheets/ops';
import * as Y from 'yjs';
import type { Intent } from '../../../../../../packages/sheet/src/engine/book/derive';
import { deriveOps } from '../../../../../../packages/sheet/src/engine/book/derive';
import { engineBook } from '../../../../../../packages/sheet/src/engine/book/handle';
import { loadBook } from '../../../../../../packages/sheet/src/engine/book/load-book';
import type { Outcome } from '../../../../../../packages/sheet/src/engine/book/log';
import { Log } from '../../../../../../packages/sheet/src/engine/book/log';
import type { Workbook } from '../../../../../../packages/sheet/src/engine/book/workbook';
import {
    batchOf,
    randomAnyOp,
    randomBookContent,
    randomFormatOp,
    randomInputOp,
} from '../../../../../../packages/sheet/src/test/engine/book/batches';
import type { Random } from '../../../../../../packages/sheet/src/test/engine/book/book-fixtures';
import { below, randomOf } from '../../../../../../packages/sheet/src/test/engine/book/book-fixtures';
import { bytes, decoded } from '../../../../../../packages/sheet/src/test/engine/book/bytes';
import { modelOf } from '../../../../../../packages/sheet/src/test/engine/book/model';

const SEEDS = Number(process.env['LOG_LAW_SEEDS'] ?? 60);
const FIRST = Number(process.env['LOG_LAW_FIRST'] ?? 1);

type ToWorker =
    | { t: 'log'; at: number; entries: (string | null)[]; own: boolean; join?: number }
    | { t: 'undo'; redo: boolean; now: number; seed: number }
    | { t: 'derive'; intent: Intent; now: number; seed: number };
type Counts = {
    loads: number;
    reloads: number;
    made: number;
    sorts: number;
    folds: number;
    whole: number;
    onTop: number;
    joined: number;
};

const textOf = (entry: unknown): string | null => (typeof entry === 'string' ? entry : null);

function freshOf(doc: Y.Doc): Workbook {
    const book = loadBook(readSheetsSnapshotJson(doc), batchLog(doc).map(readEntry));
    if (typeof book === 'string') throw new Error(`refused load: ${book}`);
    return book;
}

// One tab: the document, the main thread's side as the Session and the editor's hook keep it, and the worker's log.
class Tab {
    public readonly doc = new Y.Doc();
    public book: Workbook | undefined;
    // None once the worker said its book is behind, until the main thread loads again.
    public log: Log | undefined;
    public toWorker: ToWorker[] = [];
    // Each answer of the worker: what it took, null for a book behind its log, and whether it answers a press.
    public fromWorker: { taken: Outcome | null; press: boolean; derive: boolean }[] = [];
    // The updates this document made, for the others.
    public out: Uint8Array[] = [];
    private pressed = false;
    private deriving = false;
    private held: { text: string; join?: number }[] = [];
    // The gesture held now, if any, and the last one given.
    private gesture: number | undefined;
    private gestures = 0;

    // `client` is the document's id, which orders two entries inserted at one place: fixed, so a seed runs alike.
    public constructor(
        client: number,
        private readonly hold: boolean,
        private readonly counts: Counts,
    ) {
        this.doc.clientID = client;
        this.doc.on('update', (update: Uint8Array, origin: unknown) => {
            if (origin !== 'net') this.out.push(update);
        });
        const state = this.doc.get('state');
        batchLog(this.doc).observe((event) => {
            if (event.transaction.local || event.transaction.changed.has(state) || !this.book) return;
            let at = 0;
            for (const change of event.changes.delta) {
                if (change.retain) at += change.retain;
                if (change.delete) return this.load();
                if (Array.isArray(change.insert)) {
                    this.toWorker.push({ t: 'log', at, entries: change.insert.map(textOf), own: false });
                    at += change.insert.length;
                }
            }
        });
        sheetsStateMap(this.doc).observe(() => {
            if (this.book) this.load();
        });
    }

    // A new worker over the document as it is now: what the last one had on its way is dropped, and the edits held
    // behind a press enter the log first.
    public load(): void {
        this.counts.loads += 1;
        for (const { text } of this.held.splice(0)) batchLog(this.doc).push([text]);
        this.pressed = false;
        this.deriving = false;
        this.book = freshOf(this.doc);
        this.log = new Log(this.book, batchLog(this.doc).length);
        this.toWorker = [];
        this.fromWorker = [];
    }

    public edit(batch: Batch): void {
        if (this.deriving) return;
        const text = JSON.stringify(batch);
        if (this.hold && this.pressed) this.held.push({ text, join: this.gesture });
        else this.append(text, this.gesture);
    }

    // Holds a new gesture, or releases the one held.
    public toggleGesture(): void {
        this.gestures += 1;
        this.gesture = this.gesture === undefined ? this.gestures : undefined;
    }

    public press(redo: boolean, now: number, seed: number): void {
        if ((this.hold && this.pressed) || this.deriving) return;
        this.pressed = true;
        this.toWorker.push({ t: 'undo', redo, now, seed });
    }

    public sort(intent: Intent, now: number, seed: number): void {
        if (this.pressed || this.deriving) return;
        this.deriving = true;
        this.toWorker.push({ t: 'derive', intent, now, seed });
    }

    public workerTurn(): void {
        const message = this.toWorker.shift();
        if (!message || !this.log || !this.book) return;
        let taken: Outcome | null;
        const [steps] = this.log.steps();
        if (message.t === 'log') taken = this.log.take(message.at, message.entries, message.own, message.join);
        else if (message.t === 'undo') taken = this.log.press(message.redo, message.now, message.seed);
        else {
            // The worker computes before it builds, as the intent reads settled values.
            this.book.engine.recalc();
            taken = this.log.derive(deriveOps(engineBook(this.book), message.intent), message.now, message.seed);
            if (taken.made !== undefined) this.counts.sorts += 1;
        }
        if (message.t === 'log' && message.join !== undefined && taken?.wrote && this.log.steps()[0] === steps)
            this.counts.joined += 1;
        if (taken === null) this.log = undefined;
        else if (taken.wrote === null) this.counts.whole += 1;
        else if (message.t === 'log' && message.at < batchLog(this.doc).length - 1) this.counts.onTop += 1;
        this.fromWorker.push({ taken, press: message.t === 'undo', derive: message.t === 'derive' });
    }

    public mainTurn(): void {
        const message = this.fromWorker.shift();
        if (!message) return;
        if (!message.taken) {
            this.counts.reloads += 1;
            this.load();
            return;
        }
        if (message.taken.made !== undefined) {
            this.counts.made += 1;
            batchLog(this.doc).push([message.taken.made]);
        }
        if (message.press) {
            this.pressed = false;
            for (const { text, join } of this.held.splice(0)) this.append(text, join);
        }
        if (message.derive) this.deriving = false;
    }

    public quiet(): boolean {
        return this.toWorker.length === 0 && this.fromWorker.length === 0 && this.held.length === 0;
    }

    private append(text: string, join: number | undefined): void {
        const log = batchLog(this.doc);
        log.push([text]);
        this.toWorker.push({ t: 'log', at: log.length - 1, entries: [text], own: true, join });
    }
}

function check(tab: Tab, where: string): void {
    if (!tab.book || !tab.log) return;
    if (bytes(tab.book) !== bytes(freshOf(tab.doc)))
        throw new Error(`${where}: the book is not a fresh load of its log`);
}

function session(seed: number, counts: Counts, turns: number, foldChance: number): void {
    const random: Random = randomOf(seed);
    const tabs = [1, 2, 3].map((client) => new Tab(seed * 10 + client, seed % 2 === 0, counts));
    // The server holds the document too, and only folds.
    const server = new Y.Doc();
    server.clientID = seed * 10;
    const serverOut: Uint8Array[] = [];
    server.on('update', (update: Uint8Array, origin: unknown) => {
        if (origin !== 'net') serverOut.push(update);
    });
    writeBookSnapshot(server, encodeBook(randomBookContent(random)), undefined, null);
    const docs = [...tabs.map(({ doc }) => doc), server];
    // Updates on their way: [to, update].
    const net: [Y.Doc, Uint8Array][] = [];
    const flush = () => {
        for (const [from, out] of [
            ...tabs.map((tab): [Y.Doc, Uint8Array[]] => [tab.doc, tab.out]),
            [server, serverOut] as const,
        ]) {
            for (const update of out.splice(0)) for (const to of docs) if (to !== from) net.push([to, update]);
        }
    };
    flush();
    for (const [to, update] of net.splice(0)) Y.applyUpdate(to, update, 'net');
    for (const tab of tabs) tab.load();
    for (let turn = 0; turn < turns; turn += 1) {
        const tab = tabs[below(random, tabs.length)];
        const draw = random();
        if (draw < 0.22 && tab.book) {
            if (random() < 0.25) tab.toggleGesture();
            // An edit drawn against the book as the tab's worker holds it: a stale view, as a writer's is.
            const model = modelOf(decoded(encodeBook(tab.book.content())));
            const make: (random: Random, model: ReturnType<typeof modelOf>) => Op =
                random() < 0.75 ? (random() < 0.5 ? randomInputOp : randomFormatOp) : randomAnyOp;
            tab.edit(batchOf(random, model, make, 2));
        } else if (draw < 0.27) {
            tab.press(random() < 0.3, 41_000 + turn / 7, turn);
        } else if (draw < 0.3 && tab.book) {
            const sheets = [...tab.book.sheets.keys()];
            const top = below(random, 10);
            const left = below(random, 6);
            const intent: Intent = {
                kind: 'sort',
                sheet: sheets[below(random, sheets.length)],
                rect: [top, left, top + 1 + below(random, 8), left + below(random, 4)],
                keys: [{ column: left + below(random, 2), ascending: random() < 0.5 }],
            };
            tab.sort(intent, 41_000 + turn / 7, turn);
        } else if (draw < 0.55) {
            tab.workerTurn();
        } else if (draw < 0.7) {
            tab.mainTurn();
        } else if (draw < 0.7 + foldChance) {
            // The server folds the first entries it holds into the snapshot, as it does when a workbook closes.
            const base = readSheetsSnapshotJson(server);
            const folded = batchLog(server).slice(0, 1 + below(random, 6));
            const book = loadBook(base, folded.map(readEntry));
            if (typeof book === 'string') throw new Error(`seed ${seed}: the fold refused ${book}`);
            if (folded.length > 0 && writeBookSnapshot(server, bytes(book), base, folded)) counts.folds += 1;
        } else if (net.length > 0) {
            // Any update on its way, not the oldest: delivery is delayed and reordered.
            const [[to, update]] = net.splice(below(random, net.length), 1);
            Y.applyUpdate(to, update, 'net');
        }
        flush();
        if (tab.quiet()) check(tab, `seed ${seed} turn ${turn}`);
    }
    // Everything on its way arrives.
    for (;;) {
        for (const tab of tabs) {
            while (!tab.quiet()) {
                tab.workerTurn();
                tab.mainTurn();
            }
        }
        flush();
        if (net.length === 0) break;
        for (const [to, update] of net.splice(0)) Y.applyUpdate(to, update, 'net');
    }
    const stored = docs.map((doc) => JSON.stringify([readSheetsSnapshotJson(doc), batchLog(doc).toArray()]));
    if (new Set(stored).size !== 1) throw new Error(`seed ${seed}: the documents differ`);
    for (const tab of tabs) check(tab, `seed ${seed} end`);
    const books = tabs.map((tab) => (tab.book ? bytes(tab.book) : ''));
    if (new Set(books).size !== 1) throw new Error(`seed ${seed}: the books differ`);
}

describe('the log law', () => {
    test(`three tabs and a folding server end with one document and one book (${SEEDS} seeds from ${FIRST})`, () => {
        const counts: Counts = { loads: 0, reloads: 0, made: 0, sorts: 0, folds: 0, whole: 0, onTop: 0, joined: 0 };
        const failures: string[] = [];
        for (let seed = FIRST; seed < FIRST + SEEDS; seed += 1) {
            try {
                // Every twentieth session is long and folds seldom, so the ring drops its oldest entries.
                if (seed % 20 === 0) session(seed, counts, 4_000, 0.0005);
                else session(seed, counts, 220, 0.01);
            } catch (error) {
                failures.push(String(error instanceof Error ? error.message : error).slice(0, 300));
            }
        }
        console.log(JSON.stringify({ seeds: SEEDS, failed: failures.length, ...counts }));
        expect(failures.slice(0, 5)).toEqual([]);
        expect(counts.made).toBeGreaterThan(0);
        expect(counts.sorts).toBeGreaterThan(20);
        expect(counts.whole).toBeGreaterThan(0);
        expect(counts.onTop).toBeGreaterThan(0);
        expect(counts.reloads).toBeGreaterThan(0);
        expect(counts.folds).toBeGreaterThan(0);
        expect(counts.joined).toBeGreaterThan(20);
    }, 600_000);
});
