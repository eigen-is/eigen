// zstd compression for collab Yjs blobs (doc_snapshots.stateData, doc_updates.updateData) at the SQLite boundary. A
// Yjs snapshot embeds the whole document state verbatim, so it shrinks many times over.
// A small update stays raw, so a column holds both forms and decompressBlob tells them apart by the zstd frame magic.
// The live WebSocket sync still exchanges raw Yjs updates.

// zstd standard frame magic (little-endian 0xFD2FB528).
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd] as const;

// Below this, zstd's frame overhead outweighs the gain.
const COMPRESS_MIN_BYTES = 1024;
const ZSTD_LEVEL = 3;

export function compressBlob(bytes: Uint8Array): Buffer {
    return keptRaw(bytes) ?? Bun.zstdCompressSync(bytes, { level: ZSTD_LEVEL });
}

// The same bytes as compressBlob, compressed on Bun's thread pool, so a large blob holds no event loop.
export async function compressBlobAsync(bytes: Uint8Array): Promise<Buffer> {
    return keptRaw(bytes) ?? Bun.zstdCompress(bytes, { level: ZSTD_LEVEL });
}

export function decompressBlob(stored: Uint8Array): Uint8Array {
    const isZstd = ZSTD_MAGIC.every((byte, i) => stored[i] === byte);
    return isZstd ? Bun.zstdDecompressSync(stored) : stored;
}

function keptRaw(bytes: Uint8Array): Buffer | undefined {
    return bytes.byteLength < COMPRESS_MIN_BYTES ? Buffer.from(bytes) : undefined;
}
