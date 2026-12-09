// The types of the storage layer: what a backend such as the local disk or an S3 bucket must offer, the
// file handle a read returns, and the forms a file's bytes arrive in for a write. The backends implement
// them, and a mount and the drive above it pass them along.

import type { BunFile, S3File } from 'bun';
import type { WriteData } from '../core';

export type StorageFile = BunFile | S3File;

// A file's bytes as a write takes them: held in memory, read from storage or streamed from a request.
export type FileBytes = Buffer | Uint8Array | StorageFile | ReadableStream<Uint8Array>;

export interface StorageBackend {
    read(key: string): StorageFile;

    write(key: string, data: WriteData): Promise<number>;

    // true once the key is gone, a missing one included; false only when the call failed.
    delete(key: string): Promise<boolean>;

    // Answers the keys that stay behind: each a delete that failed, and every key left once `signal` stops the rest,
    // which it does only after the first request.
    deleteMany(keys: readonly string[], signal: AbortSignal): Promise<string[]>;

    exists(key: string): Promise<boolean>;

    size(key: string): Promise<number | null>;

    mkdir?(key: string): Promise<void>;

    rename?(oldKey: string, newKey: string): Promise<void>;

    // Copies inside the store, so the bytes never pass through this server.
    copy?(fromKey: string, toKey: string): Promise<void>;

    deleteDir?(key: string): Promise<boolean>;
}
