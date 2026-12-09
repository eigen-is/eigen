// Reads the Yjs state stored in a data.db: the newest snapshot and the updates after it, or only the ids
// that name them. A live document loads through it when it opens, and readers such as the document
// transforms capture it to work off the main thread. readYjsStateFromFile reads a data.db nobody serves,
// such as a saved version.

import { Database as BunDatabase } from 'bun:sqlite';
import { asc, desc, gt } from 'drizzle-orm';
import type { BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import * as Y from 'yjs';
import { timeSync } from '../../utils/timing';
import { ApiError, isOutOfMemory } from '../core/errors';
import type { ManagedDatabase } from '../core/managed-database';
import { decompressBlob } from './blob-codec';
import * as schema from './schema';

type DocDb = BunSQLiteDatabase<typeof schema>;

// The stored Yjs state, still compressed, copied into buffers of its own. So it can go to the document
// transform process, or be loaded right here on the main thread. The blob ids are only for the logs.
export type YjsStatePayload = {
    snapshot: { id: number; lastUpdateId: number; data: ArrayBuffer } | null;
    updates: { id: number; data: ArrayBuffer }[];
};

function copyBlob(stored: Uint8Array): ArrayBuffer {
    return new Uint8Array(stored).buffer;
}

// The transaction only selects and copies buffers, so the decompression and Y.applyUpdate can run later,
// outside the write path and maybe on another thread.
function readPayload(db: DocDb): YjsStatePayload {
    return db.transaction((tx) => {
        const snapshot = tx.select().from(schema.docSnapshots).orderBy(desc(schema.docSnapshots.id)).limit(1).get();
        const updates = snapshot
            ? tx
                  .select()
                  .from(schema.docUpdates)
                  .where(gt(schema.docUpdates.id, snapshot.lastUpdateId))
                  .orderBy(asc(schema.docUpdates.id))
                  .all()
            : tx.select().from(schema.docUpdates).orderBy(asc(schema.docUpdates.id)).all();
        return {
            snapshot: snapshot
                ? {
                      id: snapshot.id,
                      lastUpdateId: snapshot.lastUpdateId,
                      data: copyBlob(snapshot.stateData),
                  }
                : null,
            updates: updates.map((update) => ({ id: update.id, data: copyBlob(update.updateData) })),
        };
    });
}

export function readYjsStatePayload(managedDb: ManagedDatabase<typeof schema>): YjsStatePayload {
    return readPayload(managedDb.db);
}

// The ids that name the stored state, read without a blob. A row id is never used twice in one data.db, so the newest
// snapshot and the last update name one state.
export type YjsStateVersion = { snapshotId: number; lastUpdateId: number };

export function readYjsStateVersion(managedDb: ManagedDatabase<typeof schema>): YjsStateVersion {
    return managedDb.db.transaction((tx) => {
        const snapshot = tx
            .select({ id: schema.docSnapshots.id, lastUpdateId: schema.docSnapshots.lastUpdateId })
            .from(schema.docSnapshots)
            .orderBy(desc(schema.docSnapshots.id))
            .limit(1)
            .get();
        const update = tx
            .select({ id: schema.docUpdates.id })
            .from(schema.docUpdates)
            .orderBy(desc(schema.docUpdates.id))
            .limit(1)
            .get();
        return { snapshotId: snapshot?.id ?? 0, lastUpdateId: update?.id ?? snapshot?.lastUpdateId ?? 0 };
    });
}

type Materialized = {
    doc: Y.Doc;
    snapshotRawBytes: number;
    updatesApplied: number;
    bytesApplied: number;
    blobsSkipped: number;
};

// A corrupt blob is skipped and counted, so a live document still opens; whether a skip is tolerable is the
// caller's decision.
export function materializeYjsState(payload: YjsStatePayload, doc: Y.Doc = new Y.Doc(), label?: string): Materialized {
    return timeSync(`materializeYjsState ${label ?? ''}`, () => applyPayload(payload, doc, label));
}

function applyPayload(payload: YjsStatePayload, doc: Y.Doc, label?: string): Materialized {
    let snapshotRawBytes = 0;
    let bytesApplied = 0;
    let blobsSkipped = 0;

    if (payload.snapshot) {
        try {
            const data = decompressBlob(new Uint8Array(payload.snapshot.data));
            Y.applyUpdate(doc, data);
            snapshotRawBytes = data.byteLength;
        } catch (error) {
            if (isOutOfMemory(error)) throw error;
            blobsSkipped++;
            console.error(`[yjs-loader] Skipping corrupted snapshot${label ? ` for ${label}` : ''}`);
        }
    }

    for (const update of payload.updates) {
        try {
            const data = decompressBlob(new Uint8Array(update.data));
            Y.applyUpdate(doc, data);
            bytesApplied += data.byteLength;
        } catch (error) {
            if (isOutOfMemory(error)) throw error;
            blobsSkipped++;
            console.error(`[yjs-loader] Skipping corrupted update ${update.id}${label ? ` for ${label}` : ''}`);
        }
    }

    return { doc, snapshotRawBytes, updatesApplied: payload.updates.length, bytesApplied, blobsSkipped };
}

export function loadYjsState(
    managedDb: ManagedDatabase<typeof schema>,
    doc?: Y.Doc,
    label?: string,
): { doc: Y.Doc; snapshotRawBytes: number; updatesApplied: number; bytesApplied: number } {
    return materializeYjsState(readYjsStatePayload(managedDb), doc, label);
}

// Reads a data.db nobody serves, such as a saved version, opened directly so no migration runs on a copy that must
// not change. A corrupt blob throws here, so a restore can't succeed into a half-empty document.
export function readYjsStateFromFile(localPath: string, options?: { label?: string; readonly?: boolean }): Uint8Array {
    // Read-write unless the backup verify asks, so no journal appears: bun:sqlite can refuse a fresh copy read-only
    // (SQLITE_CANTOPEN), and `{ readonly: false }` builds flags it refuses too.
    const rawDb = options?.readonly ? new BunDatabase(localPath, { readonly: true }) : new BunDatabase(localPath);
    try {
        const doc = new Y.Doc();
        const payload = readPayload(drizzle(rawDb, { schema }));
        const { blobsSkipped } = materializeYjsState(payload, doc, options?.label ?? localPath);
        if (blobsSkipped > 0) {
            throw new ApiError(422, `Snapshot is corrupted (${blobsSkipped} unreadable Yjs blobs); restore aborted`);
        }
        return Y.encodeStateAsUpdate(doc);
    } finally {
        rawDb.close();
    }
}
