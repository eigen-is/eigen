// Reads and writes zip archives: stored and deflated entries, ZIP64, one disk. openZip takes untrusted uploads such as
// a docx. It caps the sizes the directory declares before it inflates anything, and inflating is synchronous, so its
// callers run in the transform process. writeZip builds our own exports whole in memory, the same bytes for the same
// input. streamZip writes an archive of any size as it is read, such as a folder's download, and compresses nothing.

import { constants, deflateRawSync, inflateRawSync } from 'node:zlib';
import { ApiError, isOutOfMemory } from './errors';

// The bytes an archive may declare in total, once inflated. It leaves room for a dense sheet at the xlsx reader's cell
// cap.
export const MAX_DECOMPRESSED_BYTES = 200 * 1024 * 1024;
// Far more entries than a real document holds.
export const MAX_ZIP_ENTRIES = 10_000;
// A zip without ZIP64 holds no part, and no archive, of this many bytes or more.
export const MAX_ZIP_BYTES = 0xffffffff;
// The longest name of an entry, its folders included.
export const MAX_ZIP_NAME_BYTES = 0xffff;

export type ZipErrorCode =
    | 'no-end'
    | 'ambiguous-end'
    | 'multi-disk'
    | 'missing-zip64'
    | 'misplaced'
    | 'encrypted'
    | 'unsupported-method'
    | 'local-name-differs'
    | 'duplicate-name'
    | 'overlap'
    | 'out-of-range'
    | 'bad-size'
    | 'bad-crc'
    | 'too-many-entries'
    | 'too-large'
    | 'corrupt';

// Every refusal of openZip and of a read. An archive past the caps is a 413, and any other refusal a 400. The message
// reaches the user, so it never names an entry, whose name is the archive's own bytes.
export class ZipError extends ApiError {
    public constructor(
        public readonly code: ZipErrorCode,
        options?: ErrorOptions,
    ) {
        const tooLarge = code === 'too-many-entries' || code === 'too-large';
        super(tooLarge ? 413 : 400, tooLarge ? 'Archive too large' : 'Not a valid zip file', options);
    }
}

type ZipEntry = {
    name: string;
    method: 0 | 8;
    crc32: number;
    compressedSize: number;
    // As declared: a read checks it.
    size: number;
};

type Located = { entry: ZipEntry; dataStart: number };

const END = 0x06054b50;
const END64 = 0x06064b50;
const END64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const DESCRIPTOR = 0x08074b50;
const ZIP64_EXTRA = 0x0001;
const MAX16 = 0xffff;
const MAX32 = 0xffffffff;
// Traditional and strong encryption.
const ENCRYPTED_FLAGS = 0x0001 | 0x0040;
const DESCRIPTOR_FLAG = 0x0008;
const UTF8_FLAG = 0x0800;

// Names are kept verbatim and found only by their exact name. A leading BOM stays part of the name, so it can't make
// one name alias another.
const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });

export function openZip(bytes: Uint8Array): ZipReader {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = (at: number) => view.getUint16(at, true);
    const u32 = (at: number) => view.getUint32(at, true);
    // Exact below 2^53. A larger value rounds, but it stays far past every cap and offset, so it is refused all the
    // same.
    const u64 = (at: number) => u32(at + 4) * 2 ** 32 + u32(at);
    const inside = (start: number, length: number, end: number) => start + length <= end;

    const end = findEnd(bytes, view);
    let count = u16(end + 10);
    let directorySize = u32(end + 12);
    let directoryStart = u32(end + 16);
    let directoryEnd = end;
    if (end >= 20 && u32(end - 20) === END64_LOCATOR) {
        const end64 = u64(end - 12);
        // Info-ZIP reads the plain record instead of the ZIP64 one when its disk numbers are neither 0 nor the
        // sentinel. Such an archive is refused rather than read two ways.
        const plainDisk = (at: number) => u16(at) === 0 || u16(at) === MAX16;
        if (u32(end - 16) !== 0 || u32(end - 4) !== 1 || !plainDisk(end + 4) || !plainDisk(end + 6)) {
            throw new ZipError('multi-disk');
        }
        if (!inside(end64, 56, end - 20) || u32(end64) !== END64) throw new ZipError('corrupt');
        // Python reads the ZIP64 end record as the 56 bytes before the locator. So the record must hold no extensible
        // data and end right at the locator, which leaves no bytes hidden between them.
        if (u64(end64 + 4) !== 44 || end64 + 56 !== end - 20) throw new ZipError('misplaced');
        if (u32(end64 + 16) !== 0 || u32(end64 + 20) !== 0 || u64(end64 + 24) !== u64(end64 + 32)) {
            throw new ZipError('multi-disk');
        }
        count = u64(end64 + 32);
        directorySize = u64(end64 + 40);
        directoryStart = u64(end64 + 48);
        directoryEnd = end64;
        // Info-ZIP, Java and Go read a plain field instead of the ZIP64 one unless it holds the sentinel. So a plain
        // field must hold the sentinel or agree.
        const agrees = (plain: number, value: number, sentinel: number) => plain === value || plain === sentinel;
        if (
            !agrees(u16(end + 8), count, MAX16) ||
            !agrees(u16(end + 10), count, MAX16) ||
            !agrees(u32(end + 12), directorySize, MAX32) ||
            !agrees(u32(end + 16), directoryStart, MAX32)
        ) {
            throw new ZipError('ambiguous-end');
        }
    } else {
        if (u16(end + 4) !== 0 || u16(end + 6) !== 0 || u16(end + 8) !== count) throw new ZipError('multi-disk');
        if (count === MAX16 || directorySize === MAX32 || directoryStart === MAX32) throw new ZipError('missing-zip64');
    }
    // The directory ends where the end record starts, and each of its entries takes at least 46 bytes.
    if (directoryStart + directorySize !== directoryEnd || count * 46 > directorySize) throw new ZipError('misplaced');
    if (count > MAX_ZIP_ENTRIES) throw new ZipError('too-many-entries');

    const entries = new Map<string, Located>();
    const spans: [start: number, end: number][] = [];
    let declaredTotal = 0;
    let at = directoryStart;
    for (let index = 0; index < count; index++) {
        if (!inside(at, 46, directoryEnd) || u32(at) !== CENTRAL) throw new ZipError('corrupt');
        const flags = u16(at + 8);
        const method = u16(at + 10);
        const nameLength = u16(at + 28);
        const extraStart = at + 46 + nameLength;
        const extraLength = u16(at + 30);
        const next = extraStart + extraLength + u16(at + 32);
        if (next > directoryEnd) throw new ZipError('corrupt');
        const nameBytes = bytes.subarray(at + 46, extraStart);
        // Decoded as UTF-8 whatever the flag says. OOXML names are ASCII, which CP437 reads the same, and a name is
        // only ever matched exactly.
        const name = utf8.decode(nameBytes);
        if (flags & ENCRYPTED_FLAGS) throw new ZipError('encrypted');
        if (method !== 0 && method !== 8) throw new ZipError('unsupported-method');

        let size = u32(at + 24);
        let compressedSize = u32(at + 20);
        let offset = u32(at + 42);
        if (size === MAX32 || compressedSize === MAX32 || offset === MAX32) {
            const extra = findExtra(view, extraStart, extraLength, ZIP64_EXTRA);
            let field = extra?.start ?? 0;
            const take = () => {
                if (!extra || field + 8 > extra.end) throw new ZipError('missing-zip64');
                const value = u64(field);
                field += 8;
                return value;
            };
            if (size === MAX32) size = take();
            if (compressedSize === MAX32) compressedSize = take();
            if (offset === MAX32) offset = take();
        }
        declaredTotal += size;
        if (declaredTotal > MAX_DECOMPRESSED_BYTES) throw new ZipError('too-large');

        if (!inside(offset, 30, directoryStart)) throw new ZipError('out-of-range');
        if (u32(offset) !== LOCAL) throw new ZipError('corrupt');
        if (u16(offset + 6) & ENCRYPTED_FLAGS) throw new ZipError('encrypted');
        const localNameLength = u16(offset + 26);
        const dataStart = offset + 30 + localNameLength + u16(offset + 28);
        if (!inside(dataStart, compressedSize, directoryStart)) throw new ZipError('out-of-range');
        if (Buffer.compare(bytes.subarray(offset + 30, offset + 30 + localNameLength), nameBytes) !== 0) {
            throw new ZipError('local-name-differs');
        }
        if (entries.has(name)) throw new ZipError('duplicate-name');
        entries.set(name, { entry: { name, method, crc32: u32(at + 16), compressedSize, size }, dataStart });
        spans.push([offset, dataStart + compressedSize]);
        at = next;
    }
    if (at !== directoryEnd) throw new ZipError('misplaced');

    spans.sort((a, b) => a[0] - b[0]);
    // Bytes before the first entry could make the file read as another format too.
    if ((spans[0]?.[0] ?? directoryStart) !== 0) throw new ZipError('misplaced');
    for (let index = 1; index < spans.length; index++) {
        if (spans[index][0] < spans[index - 1][1]) throw new ZipError('overlap');
    }
    return new ZipReader(bytes, entries);
}

// Some real files have bytes after the end record, and Office reads them, so these pass when the record's own fields
// hold. A second record, or a signature after the one found, is refused, as another reader may pick that one.
function findEnd(bytes: Uint8Array, view: DataView): number {
    const found: number[] = [];
    let last: number | undefined;
    for (let at = bytes.length - 4; at >= Math.max(0, bytes.length - 22 - MAX16); at--) {
        if (bytes[at] !== 0x50 || view.getUint32(at, true) !== END) continue;
        last ??= at;
        if (at + 22 > bytes.length) continue;
        const commentEnd = at + 22 + view.getUint16(at + 20, true);
        const directoryStart = view.getUint32(at + 16, true);
        // This is java.util.zip's check. It looks only at the plain fields, so a ZIP64 archive gets no leeway.
        const trailed =
            commentEnd < bytes.length &&
            directoryStart + view.getUint32(at + 12, true) === at &&
            view.getUint32(directoryStart, true) === CENTRAL &&
            view.getUint32(0, true) === LOCAL &&
            (at < 20 || view.getUint32(at - 20, true) !== END64_LOCATOR);
        if (commentEnd === bytes.length || trailed) found.push(at);
    }
    if (found.length === 0) throw new ZipError('no-end');
    if (found.length > 1 || found[0] !== last) throw new ZipError('ambiguous-end');
    return found[0];
}

function findExtra(
    view: DataView,
    start: number,
    length: number,
    id: number,
): { start: number; end: number } | undefined {
    for (let at = start; at + 4 <= start + length; at += 4 + view.getUint16(at + 2, true)) {
        // An extra field's declared length is cut off where the header's extras end.
        if (view.getUint16(at, true) === id) {
            return { start: at + 4, end: Math.min(at + 4 + view.getUint16(at + 2, true), start + length) };
        }
    }
    return undefined;
}

// The entries openZip found, each inflated and checked when it is read.
export class ZipReader {
    readonly #bytes: Uint8Array;
    readonly #entries: Map<string, Located>;

    public constructor(bytes: Uint8Array, entries: Map<string, Located>) {
        this.#bytes = bytes;
        this.#entries = entries;
    }

    public names(): string[] {
        return [...this.#entries.keys()];
    }

    public entry(name: string): ZipEntry | undefined {
        return this.#entries.get(name)?.entry;
    }

    public read(name: string): Uint8Array | undefined {
        const located = this.#entries.get(name);
        return located && this.#inflate(located);
    }

    #inflate({ entry, dataStart }: Located): Uint8Array {
        const raw = this.#bytes.subarray(dataStart, dataStart + entry.compressedSize);
        const data = entry.method === 0 ? raw : inflate(raw, entry.size);
        if (data.length !== entry.size) throw new ZipError('bad-size');
        if (Bun.hash.crc32(data) !== entry.crc32) throw new ZipError('bad-crc');
        return data;
    }
}

function inflate(raw: Uint8Array, size: number): Uint8Array {
    try {
        // zlib stops at maxOutputLength. Bun.inflateSync has no such bound.
        return inflateRawSync(raw, { maxOutputLength: Math.max(1, size) });
    } catch (error) {
        if (error instanceof RangeError && 'code' in error && error.code === 'ERR_BUFFER_TOO_LARGE') {
            throw new ZipError('bad-size');
        }
        if (isOutOfMemory(error)) throw error;
        throw new ZipError('corrupt', { cause: error });
    }
}

// An entry's data is whole, or a function that yields it as chunks once the writer reaches it. Chunks let a part too
// large to hold whole be written.
export type ZipWriteEntry = {
    name: string;
    data: Uint8Array | string | (() => Iterable<Uint8Array | string>);
    store?: boolean;
};

// A name that ends in / is a folder, with no data.
export type ZipStreamEntry = {
    name: string;
    modified: Date;
    data?: Uint8Array | AsyncIterable<Uint8Array>;
    // About how many bytes a stream holds, as a file may change before it is read.
    size?: number;
};

// An entry as its local header and the directory hold it.
type EntryHeader = {
    name: Uint8Array;
    method: 0 | 8;
    dosTime: number;
    dosDay: number;
    crc32: number;
    compressedSize: number;
    size: number;
    // The CRC-32 and the sizes come after the data, in a descriptor whose sizes are this many bytes wide.
    descriptorWidth?: 4 | 8;
    // File type and permissions. Without one the entry is made by DOS, which has none.
    unixMode?: number;
};

const utf8Encoder = new TextEncoder();
const NO_BYTES = new Uint8Array(0);
// The first and the last moment a zip can date an entry.
const DOS_EPOCH = Date.UTC(1980, 0, 1);
const DOS_LAST = Date.UTC(2107, 11, 31, 23, 59, 58);
const EMPTY_FINAL_BLOCK = new Uint8Array([0x03, 0x00]);
// The most a stored deflate block holds.
const MAX_BLOCK_BYTES = 0xffff;
// Java's ZipInputStream reads 8-byte sizes in a descriptor only past 4 GB, so a stream said to hold less than this gets
// 4-byte ones. The other 2 GB are room for a file that grows.
const MAX_PLAIN_STREAM_BYTES = 2 ** 31;
const UNIX = 3 << 8;

export function zipNeedsZip64(): Error {
    return new Error('The zip needs ZIP64');
}

// Writes the entries in order, each deflated unless `store` is set. It writes no ZIP64, so an archive past 4 GB or
// 65,534 entries throws. Every entry is dated the DOS epoch, so the same input always zips to the same bytes.
export function writeZip(files: Iterable<ZipWriteEntry>): Uint8Array {
    const names = new Set<string>();
    const chunks: Uint8Array[] = [];
    const central: Uint8Array[] = [];
    const epoch = dosDate(new Date(DOS_EPOCH));
    let offset = 0;
    for (const file of files) {
        if (names.has(file.name)) throw new Error(`${file.name} is zipped twice`);
        names.add(file.name);
        const name = utf8Encoder.encode(file.name);
        const { body, size, crc32 } = entryBody(file);
        const compressedSize = body.reduce((sum, chunk) => sum + chunk.length, 0);
        const localSize = 30 + name.length + compressedSize;
        if (
            name.length > MAX_ZIP_NAME_BYTES ||
            size >= MAX_ZIP_BYTES ||
            offset + localSize >= MAX_ZIP_BYTES ||
            names.size >= MAX16
        ) {
            throw zipNeedsZip64();
        }
        const header: EntryHeader = { name, method: file.store ? 0 : 8, ...epoch, crc32, compressedSize, size };
        chunks.push(localHeader(header), ...body);
        central.push(centralHeader(header, offset));
        offset += localSize;
    }
    const directorySize = central.reduce((sum, entry) => sum + entry.length, 0);
    if (offset + directorySize >= MAX_ZIP_BYTES) throw zipNeedsZip64();
    const end = endRecords(central.length, directorySize, offset);
    const out = new Uint8Array(offset + directorySize + end.length);
    let at = 0;
    for (const chunk of [...chunks, ...central, end]) {
        out.set(chunk, at);
        at += chunk.length;
    }
    return out;
}

// Whole data is deflated by libdeflate, which is smaller and faster than zlib. libdeflate can't stream, and holding a
// 4M-cell sheet whole for it costs 0.4 GB, so chunks go through zlib one at a time.
function entryBody(file: ZipWriteEntry): { body: Uint8Array[]; size: number; crc32: number } {
    if (typeof file.data !== 'function') {
        const data = typeof file.data === 'string' ? utf8Encoder.encode(file.data) : file.data;
        const body = file.store
            ? data
            : Bun.deflateSync(onArrayBuffer(data) ? data : data.slice(), { library: 'libdeflate' });
        return { body: [body], size: data.length, crc32: Bun.hash.crc32(data) };
    }
    const body: Uint8Array[] = [];
    let size = 0;
    let crc32 = 0;
    for (const chunk of file.data()) {
        const data = typeof chunk === 'string' ? utf8Encoder.encode(chunk) : chunk;
        size += data.length;
        // Checked as the part grows, so a part past what a zip without ZIP64 holds stops before it fills memory.
        if (size >= MAX_ZIP_BYTES) throw zipNeedsZip64();
        crc32 = Bun.hash.crc32(data, crc32);
        // A sync flush ends each chunk on a byte boundary, so the next chunk's blocks continue the same stream.
        body.push(file.store ? data : deflateRawSync(data, { finishFlush: constants.Z_SYNC_FLUSH }));
    }
    if (!file.store) body.push(EMPTY_FINAL_BLOCK);
    return { body, size, crc32 };
}

// Bun's types refuse a view of a SharedArrayBuffer. No entry is one, but the type still has to be narrowed.
function onArrayBuffer(data: Uint8Array): data is Uint8Array<ArrayBuffer> {
    return data.buffer instanceof ArrayBuffer;
}

// Writes the entries as they come, uncompressed, each read only as fast as its zip is. Whole data is stored, its size
// and CRC-32 up front. A stream's are known only at its end, so they follow the data.
export async function* streamZip(entries: AsyncIterable<ZipStreamEntry>): AsyncGenerator<Uint8Array> {
    const names = new Set<string>();
    // One growing buffer, as an array for each of a million entries costs several times its bytes.
    const directory = new Bun.ArrayBufferSink();
    let directorySize = 0;
    let offset = 0;
    for await (const { name, modified, data = NO_BYTES, size } of entries) {
        const source = data instanceof Uint8Array ? data : data[Symbol.asyncIterator]();
        // Not a for await, which would leave the data open when the zip stops before its first chunk.
        try {
            if (names.has(name)) throw new Error(`${name} is zipped twice`);
            names.add(name);
            const nameBytes = utf8Encoder.encode(name);
            if (nameBytes.length > MAX_ZIP_NAME_BYTES) throw new Error('A name is too long for a zip');
            const common = { name: nameBytes, ...dosDate(modified), unixMode: name.endsWith('/') ? 0o40755 : 0o100644 };
            const start = offset;
            if (source instanceof Uint8Array) {
                const header: EntryHeader = {
                    ...common,
                    method: 0,
                    crc32: Bun.hash.crc32(source),
                    compressedSize: source.length,
                    size: source.length,
                };
                const local = localHeader(header);
                yield local;
                if (source.length > 0) yield source;
                offset += local.length + source.length;
                directorySize += directory.write(centralHeader(header, start));
                continue;
            }
            const descriptorWidth = size !== undefined && size < MAX_PLAIN_STREAM_BYTES ? 4 : 8;
            // Deflate even without compression: a reader on a pipe can't tell where stored data of unknown size ends.
            const header: EntryHeader = { ...common, method: 8, crc32: 0, compressedSize: 0, size: 0, descriptorWidth };
            const local = localHeader(header);
            yield local;
            for (let next = await source.next(); !next.done; next = await source.next()) {
                if (next.value.length === 0) continue;
                const blocks = storedBlocks(next.value);
                header.crc32 = Bun.hash.crc32(next.value, header.crc32);
                header.size += next.value.length;
                header.compressedSize += blocks.length;
                if (descriptorWidth === 4 && header.compressedSize + EMPTY_FINAL_BLOCK.length >= MAX32) {
                    throw new Error(`${name} holds far more than its size says`);
                }
                yield blocks;
            }
            header.compressedSize += EMPTY_FINAL_BLOCK.length;
            const descriptor = record([
                [DESCRIPTOR, 4],
                [header.crc32, 4],
                [header.compressedSize, descriptorWidth],
                [header.size, descriptorWidth],
            ]);
            yield Buffer.concat([EMPTY_FINAL_BLOCK, descriptor]);
            offset += local.length + header.compressedSize + descriptor.length;
            directorySize += directory.write(centralHeader(header, start));
        } finally {
            if (!(source instanceof Uint8Array)) await source.return?.();
        }
    }
    if (names.size > 0) yield new Uint8Array(directory.end());
    yield endRecords(names.size, directorySize, offset);
}

// Deflate blocks that hold the chunk as it is.
function storedBlocks(chunk: Uint8Array): Uint8Array {
    const out = new Uint8Array(chunk.length + 5 * Math.ceil(chunk.length / MAX_BLOCK_BYTES));
    const view = new DataView(out.buffer);
    let at = 0;
    for (let start = 0; start < chunk.length; start += MAX_BLOCK_BYTES) {
        const block = chunk.subarray(start, start + MAX_BLOCK_BYTES);
        view.setUint16(at + 1, block.length, true);
        view.setUint16(at + 3, ~block.length, true);
        out.set(block, at + 5);
        at += 5 + block.length;
    }
    return out;
}

// A zip has no time zone, so the date is written in UTC.
function dosDate(date: Date): { dosTime: number; dosDay: number } {
    const at = new Date(Math.min(Math.max(date.getTime(), DOS_EPOCH), DOS_LAST));
    return {
        dosTime: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | (at.getUTCSeconds() >> 1),
        dosDay: ((at.getUTCFullYear() - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
    };
}

function localHeader(header: EntryHeader): Uint8Array {
    if (header.descriptorWidth !== 8) return record([[LOCAL, 4], ...sharedFields(header, 20, 0)], header.name);
    // The ZIP64 field tells a reader that the sizes in the descriptor are 8 bytes wide.
    const zip64 = record([
        [ZIP64_EXTRA, 2],
        [16, 2],
        [0, 8],
        [0, 8],
    ]);
    const unknown = { ...header, crc32: 0, compressedSize: MAX32, size: MAX32 };
    return record([[LOCAL, 4], ...sharedFields(unknown, 45, zip64.length)], header.name, zip64);
}

// Only a value too large for its plain field goes in a ZIP64 one: `ditto` extracts nothing from an archive that has
// them where they aren't needed.
function centralHeader(header: EntryHeader, offset: number): Uint8Array {
    const large = [header.size, header.compressedSize, offset].filter((value) => value >= MAX32);
    const zip64 =
        large.length === 0
            ? NO_BYTES
            : record([[ZIP64_EXTRA, 2], [8 * large.length, 2], ...large.map((value): Field => [value, 8])]);
    const version = header.descriptorWidth === 8 || large.length > 0 ? 45 : 20;
    return record(
        [
            [CENTRAL, 4],
            [header.unixMode === undefined ? version : UNIX | version, 2],
            ...sharedFields(header, version, zip64.length),
            [0, 2],
            [0, 2],
            [0, 2],
            [(header.unixMode ?? 0) * 2 ** 16, 4],
            [Math.min(offset, MAX32), 4],
        ],
        header.name,
        zip64,
    );
}

// The fields a local and a central header have in common, in their order.
function sharedFields(header: EntryHeader, version: 20 | 45, extraLength: number): Field[] {
    const utf8Flag = header.name.some((byte) => byte > 0x7f) ? UTF8_FLAG : 0;
    return [
        [version, 2],
        [utf8Flag | (header.descriptorWidth ? DESCRIPTOR_FLAG : 0), 2],
        [header.method, 2],
        [header.dosTime, 2],
        [header.dosDay, 2],
        [header.crc32, 4],
        [Math.min(header.compressedSize, MAX32), 4],
        [Math.min(header.size, MAX32), 4],
        [header.name.length, 2],
        [extraLength, 2],
    ];
}

function endRecords(count: number, directorySize: number, directoryStart: number): Uint8Array {
    const zip64: Field[] = [
        [END64, 4],
        [44, 8],
        [UNIX | 45, 2],
        [45, 2],
        [0, 4],
        [0, 4],
        [count, 8],
        [count, 8],
        [directorySize, 8],
        [directoryStart, 8],
        [END64_LOCATOR, 4],
        [0, 4],
        [directoryStart + directorySize, 8],
        [1, 4],
    ];
    return record([
        ...(count >= MAX16 || directorySize >= MAX32 || directoryStart >= MAX32 ? zip64 : []),
        [END, 4],
        [0, 2],
        [0, 2],
        [Math.min(count, MAX16), 2],
        [Math.min(count, MAX16), 2],
        [Math.min(directorySize, MAX32), 4],
        [Math.min(directoryStart, MAX32), 4],
        [0, 2],
    ]);
}

type Field = [value: number, width: 2 | 4 | 8];

function record(fields: Field[], ...tail: Uint8Array[]): Uint8Array {
    const length = fields.reduce((sum, [, width]) => sum + width, 0);
    const out = new Uint8Array(tail.reduce((sum, bytes) => sum + bytes.length, length));
    const view = new DataView(out.buffer);
    let at = 0;
    for (const [value, width] of fields) {
        if (width === 8) view.setBigUint64(at, BigInt(value), true);
        else if (width === 4) view.setUint32(at, value, true);
        else view.setUint16(at, value, true);
        at += width;
    }
    for (const bytes of tail) {
        out.set(bytes, at);
        at += bytes.length;
    }
    return out;
}
