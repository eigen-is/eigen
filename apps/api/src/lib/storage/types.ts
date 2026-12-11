// The types of the storage layer: what a backend such as the local disk or an S3 bucket must offer, the file handle
// a read returns, and the forms a file's bytes arrive in for a write, with the key-by-key delete the backends share.
// The backends implement them, and a mount and the drive above it pass them along.

import type { BunFile, S3File } from 'bun';
import type { WriteData } from '../core';
import { runInChunks } from '../core';

// Enough to keep the disk or the bucket busy without queueing a whole folder's deletes at once.
export const DELETES_IN_FLIGHT = 64;

export type StorageFile = BunFile | S3File;

// A file's bytes as a write takes them: held in memory, read from storage or streamed from a request.
export type FileBytes = Buffer | Uint8Array | StorageFile | ReadableStream<Uint8Array>;

export interface StorageBackend {
    read(key: string): StorageFile;

    write(key: string, data: WriteData): Promise<number>;

    // true once the key is gone, a missing one included; false only when the call failed.
    delete(key: string): Promise<boolean>;

    // Answers the keys that stay behind, each one the store kept.
    deleteMany(keys: readonly string[]): Promise<string[]>;

    exists(key: string): Promise<boolean>;

    size(key: string): Promise<number | null>;

    mkdir?(key: string): Promise<void>;

    rename?(oldKey: string, newKey: string): Promise<void>;

    // Copies inside the store, so the bytes never pass through this server.
    copy?(fromKey: string, toKey: string): Promise<void>;

    deleteDir?(key: string): Promise<boolean>;
}

export function deleteEach(backend: StorageBackend, keys: readonly string[]): Promise<string[]> {
    return runInChunks(keys, DELETES_IN_FLIGHT, async (chunk) => {
        const deleted = await Promise.all(chunk.map((key) => backend.delete(key)));
        return chunk.filter((_, i) => !deleted[i]);
    });
}
