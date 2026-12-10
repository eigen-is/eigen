// Saves one open collab document to its data.db. Every Yjs update becomes a row as it happens, and from time to time
// the rows fold into one snapshot of the whole state, so data.db stays small and loads fast. A CollabDocument makes one
// when it opens, hands it each update after sending it to the peers, and destroys it when it closes, which writes a
// last snapshot.

import { desc, lt, lte } from 'drizzle-orm';
import type { BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import * as Y from 'yjs';
import { setLoopLabel } from '../../utils/loop-lag';
import { timeSync } from '../../utils/timing';
import type { ManagedDatabase } from '../core';
import { storageGone } from '../core';
import { compressBlob, compressBlobAsync } from './blob-codec';
import * as schema from './schema';
import { loadYjsState } from './yjs-loader';

// A fold waits for update bytes worth a quarter of the last snapshot, so its cost per stored byte stays flat. A load
// pays per row too, so FOLD_MAX_UPDATES bounds a run of keystrokes.
export const FOLD_MIN_BYTES = 1_000_000;
export const FOLD_MAX_UPDATES = 5_000;
const FOLD_SNAPSHOT_SHARE = 4;

// What one fold covers: the state it encoded, the newest update row that state holds, and the counts up to that row.
type Fold = { state: Uint8Array; lastUpdateId: number; updates: number; bytes: number };

export class DbProvider {
    private readonly db: BunSQLiteDatabase<typeof schema>;
    private readonly doc: Y.Doc;
    private readonly label: string;
    private updatesSinceSnapshot: number;
    private bytesSinceSnapshot: number;
    private snapshotRawBytes: number;
    // From the update that schedules a fold until the fold has written, so only one runs at a time.
    private folding = false;
    private foldTimer: ReturnType<typeof setImmediate> | undefined;
    private closed = false;

    // The stored state loads before the document hands over updates, so loading saves nothing. A blob that fails to load
    // refuses the open as gone data, because the next fold would store the document without it and delete it.
    public constructor(doc: Y.Doc, label: string, managedDb: ManagedDatabase<typeof schema>) {
        this.db = managedDb.db;
        this.doc = doc;
        this.label = label;
        const { snapshotRawBytes, updatesApplied, bytesApplied, blobsSkipped } = loadYjsState(managedDb, doc, label);
        if (blobsSkipped > 0) {
            throw storageGone(new Error(`${label} has ${blobsSkipped} unreadable Yjs blobs`));
        }
        this.snapshotRawBytes = snapshotRawBytes;
        this.updatesSinceSnapshot = updatesApplied;
        this.bytesSinceSnapshot = bytesApplied;
    }

    // A fold in flight finds the provider closed and writes nothing, since this snapshot covers more.
    public destroy(): void {
        this.closed = true;
        clearImmediate(this.foldTimer);
        try {
            timeSync(`fold ${this.label}`, () => {
                const fold = this.capture();
                if (fold) this.write(fold, compressBlob(fold.state));
            });
        } catch (error) {
            console.error(`[DbProvider] Error creating snapshot for ${this.label}:`, error);
        }
    }

    // Never throws. It runs inside the cleanup of a Yjs transaction, and a throw there leaves that cleanup unfinished,
    // so every later update would be neither saved nor sent. An update whose row fails still counts, so the next
    // snapshot fills the gap with the whole state.
    public storeUpdate(update: Uint8Array): void {
        this.updatesSinceSnapshot++;
        this.bytesSinceSnapshot += update.byteLength;
        try {
            this.db
                .insert(schema.docUpdates)
                .values({ updateData: compressBlob(update) })
                .run();

            const foldBytes = Math.max(FOLD_MIN_BYTES, this.snapshotRawBytes / FOLD_SNAPSHOT_SHARE);
            if (this.folding || (this.updatesSinceSnapshot < FOLD_MAX_UPDATES && this.bytesSinceSnapshot < foldBytes)) {
                return;
            }
            this.folding = true;
            this.foldTimer = setImmediate(() => this.fold());
        } catch (error) {
            console.error(`[DbProvider] Error storing update for ${this.label}:`, error);
        }
    }

    private async fold(): Promise<void> {
        setLoopLabel(`fold ${this.label}`);
        try {
            const fold = timeSync(`fold encode ${this.label}`, () => this.capture());
            if (!fold) return;
            const stateData = await compressBlobAsync(fold.state);
            // A close meanwhile wrote a newer snapshot, and data.db may be open again for the next document.
            if (!this.closed) this.write(fold, stateData);
        } catch (error) {
            // The update rows survive, as only the write deletes them, and the next update tries again.
            console.error(`[DbProvider] Error creating snapshot for ${this.label}:`, error);
        } finally {
            this.folding = false;
        }
    }

    // The state and the newest row are read together, so the snapshot holds exactly the rows up to that one. With no
    // row, only an update whose row failed needs a snapshot.
    private capture(): Fold | null {
        const lastUpdate = this.db
            .select({ id: schema.docUpdates.id })
            .from(schema.docUpdates)
            .orderBy(desc(schema.docUpdates.id))
            .limit(1)
            .get();
        if (!lastUpdate && this.updatesSinceSnapshot === 0) return null;
        return {
            state: Y.encodeStateAsUpdate(this.doc),
            lastUpdateId: lastUpdate?.id ?? 0,
            updates: this.updatesSinceSnapshot,
            bytes: this.bytesSinceSnapshot,
        };
    }

    // Rows stored after the fold's last one stay, and so do their counts.
    private write(fold: Fold, stateData: Buffer): void {
        this.db.transaction((tx) => {
            const snapshot = tx
                .insert(schema.docSnapshots)
                .values({ stateData, lastUpdateId: fold.lastUpdateId })
                .returning({ id: schema.docSnapshots.id })
                .get();
            tx.delete(schema.docUpdates).where(lte(schema.docUpdates.id, fold.lastUpdateId)).run();
            // data.db keeps only the newest snapshot, so a load reads one row and the updates after it. The version
            // history lives in the container's versions folder.
            tx.delete(schema.docSnapshots).where(lt(schema.docSnapshots.id, snapshot.id)).run();
        });
        this.snapshotRawBytes = fold.state.byteLength;
        this.updatesSinceSnapshot -= fold.updates;
        this.bytesSinceSnapshot -= fold.bytes;
    }
}
