// The types of the storage layer: what a backend such as the local disk or an S3 bucket must offer, the
// file handle a read returns, and the forms a file's bytes arrive in for a write. The backends implement
// them, and a mount and the drive above it pass them along. The chunked delete both backends share sits here too.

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

    // Answers the keys that stay behind, as deleteInChunks does.
    deleteMany(keys: readonly string[], signal: AbortSignal): Promise<string[]>;

    exists(key: string): Promise<boolean>;

    size(key: string): Promise<number | null>;

    mkdir?(key: string): Promise<void>;

    rename?(oldKey: string, newKey: string): Promise<void>;

    // Copies inside the store, so the bytes never pass through this server.
    copy?(fromKey: string, toKey: string): Promise<void>;

    deleteDir?(key: string): Promise<boolean>;
}

// Deletes the keys a chunk at a time and answers those that stay behind: each one `remove` kept, and every key left
// once `signal` stops the rest. The first chunk is always sent, so a delete started before the abort removes its keys.
export async function deleteInChunks(
    keys: readonly string[],
    size: number,
    signal: AbortSignal,
    remove: (chunk: readonly string[]) => Promise<string[]>,
): Promise<string[]> {
    const kept: string[] = [];
    for (let start = 0; start < keys.length; start += size) {
        const chunk = keys.slice(start, start + size);
        kept.push(...(start > 0 && signal.aborted ? chunk : await remove(chunk)));
    }
    return kept;
}
