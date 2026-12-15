import { describe, expect, test } from 'bun:test';
import type { ZipStreamEntry } from '../../lib/core/zip';
import { openZip, streamZip } from '../../lib/core/zip';

const MODIFIED = new Date('2026-12-15T10:30:42Z');
const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const END64 = 0x06064b50;
const LOCATOR64 = 0x07064b50;
const DESCRIPTOR = 0x08074b50;
const MAX32 = 0xffffffff;

const text = new TextDecoder();
const bytesOf = (value: string) => new TextEncoder().encode(value);

async function* each<T>(items: Iterable<T>): AsyncGenerator<T> {
    yield* items;
}

async function zipOf(entries: ZipStreamEntry[]) {
    return Buffer.concat(await Array.fromAsync(streamZip(each(entries))));
}

function file(name: string, data?: ZipStreamEntry['data'], modified = MODIFIED): ZipStreamEntry {
    return { name, modified, data };
}

// Data that says it holds `length` bytes and holds none, so an archive can reach 4 GB without them.
function claiming(length: number): Uint8Array {
    return Object.defineProperty(new Uint8Array(0), 'length', { value: length });
}

// Data that is open before its first chunk is asked for, as an HTTP response is, and never ends.
function openData(onClose: () => void): AsyncIterable<Uint8Array> {
    return {
        [Symbol.asyncIterator]: () => ({
            next: async () => ({ done: false, value: bytesOf('more') }),
            return: async () => {
                onClose();
                return { done: true, value: undefined };
            },
        }),
    };
}

// Every header of a directory without ZIP64 records, which starts at `at`.
function centralHeaders(zip: Buffer, at = zip.readUInt32LE(zip.length - 22 + 16)) {
    const headers = [];
    while (zip.readUInt32LE(at) === CENTRAL) {
        const nameEnd = at + 46 + zip.readUInt16LE(at + 28);
        const next = nameEnd + zip.readUInt16LE(at + 30);
        headers.push({
            at,
            name: zip.toString('utf8', at + 46, nameEnd),
            extra: zip.subarray(nameEnd, next),
            offset: zip.readUInt32LE(at + 42),
        });
        at = next;
    }
    return headers;
}

async function run(command: string[], stdin: Uint8Array): Promise<string> {
    const child = Bun.spawn(command, { stdin, stdout: 'pipe', stderr: 'pipe' });
    const [out, error, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
    ]);
    if (code !== 0) throw new Error(`${command[0]} exited ${code}: ${error}`);
    return out;
}

describe('streamZip writes', () => {
    test('whole bytes stored, with their size and CRC-32 in a plain local header', async () => {
        const data = bytesOf('application/eigendoc');
        const zip = await zipOf([file('mimetype', data)]);
        expect(zip.readUInt32LE(0)).toBe(LOCAL);
        expect(zip.readUInt16LE(4)).toBe(20);
        expect(zip.readUInt16LE(6)).toBe(0);
        expect(zip.readUInt16LE(8)).toBe(0);
        expect(zip.readUInt32LE(14)).toBe(Bun.hash.crc32(data));
        expect(zip.readUInt32LE(18)).toBe(data.length);
        expect(zip.readUInt32LE(22)).toBe(data.length);
        expect(zip.readUInt16LE(28)).toBe(0);
        expect(zip.subarray(30, 38 + data.length).toString()).toBe('mimetypeapplication/eigendoc');
        expect(zip.readUInt32LE(38 + data.length)).toBe(CENTRAL);
        expect(text.decode(openZip(zip).read('mimetype'))).toBe('application/eigendoc');
    });

    test('a stream said to be small without ZIP64, its real sizes in a 4-byte descriptor', async () => {
        const zip = await zipOf([{ ...file('a.txt', each([bytesOf('Hello '), bytesOf('world')])), size: 5 }]);
        const name = '612e747874';
        const dated = 'd5538f5d';
        const sums = '529ed68b 17000000 0b000000';
        const expected = [
            `504b0304 1400 0800 0800 ${dated} 00000000 00000000 00000000 0500 0000 ${name}`,
            '00 0600 f9ff 48656c6c6f20',
            '00 0500 faff 776f726c64',
            '0300',
            `504b0708 ${sums}`,
            `504b0102 1403 1400 0800 0800 ${dated} ${sums} 0500 0000 0000 0000 0000 0000a481 00000000 ${name}`,
            '504b0506 0000 0000 0100 0100 33000000 4a000000 0000',
        ];
        expect(zip.toString('hex')).toBe(expected.join('').replaceAll(' ', ''));
        expect(text.decode(openZip(zip).read('a.txt'))).toBe('Hello world');
    });

    test.each([
        [0, 20],
        [2 ** 31 - 1, 20],
        [2 ** 31, 45],
        [undefined, 45],
    ])('a stream of about %p bytes as version %i in both its headers', async (size, version) => {
        const zip = await zipOf([{ ...file('a.txt', each([bytesOf('a')])), size }]);
        const [{ at }] = centralHeaders(zip);
        expect([zip.readUInt16LE(4), zip[at + 4], zip.readUInt16LE(at + 6)]).toEqual([version, version, version]);
    });

    test('a stream of unknown size as deflate, its sizes in a ZIP64 descriptor after it and no ZIP64 in its directory entry', async () => {
        const zip = await zipOf([file('a.txt', each([bytesOf('Hello '), bytesOf('world')]))]);
        expect(zip.readUInt16LE(4)).toBe(45);
        expect(zip.readUInt16LE(6)).toBe(0x0008);
        expect(zip.readUInt16LE(8)).toBe(8);
        expect(zip.readUInt32LE(14)).toBe(0);
        expect(zip.readUInt32LE(18)).toBe(MAX32);
        expect(zip.readUInt32LE(22)).toBe(MAX32);
        expect(zip.readUInt16LE(28)).toBe(20);
        expect(zip.readUInt16LE(35)).toBe(0x0001);
        expect(zip.readUInt16LE(37)).toBe(16);

        const [header] = centralHeaders(zip);
        const descriptor = header.at - 24;
        const compressedSize = descriptor - (30 + 5 + 20);
        expect(zip.readUInt32LE(descriptor)).toBe(DESCRIPTOR);
        expect(zip.readUInt32LE(descriptor + 4)).toBe(Bun.hash.crc32(bytesOf('Hello world')));
        expect(zip.readBigUInt64LE(descriptor + 8)).toBe(BigInt(compressedSize));
        expect(zip.readBigUInt64LE(descriptor + 16)).toBe(11n);

        expect(zip.readUInt16LE(header.at + 8)).toBe(0x0008);
        expect(zip.readUInt32LE(header.at + 20)).toBe(compressedSize);
        expect(zip.readUInt32LE(header.at + 24)).toBe(11);
        expect(header.extra).toHaveLength(0);
        expect(zip.readUInt32LE(zip.length - 22)).toBe(END);
        expect(header.at + 46 + 5).toBe(zip.length - 22);

        const reader = openZip(zip);
        expect(reader.entry('a.txt')?.method).toBe(8);
        expect(text.decode(reader.read('a.txt'))).toBe('Hello world');
    });

    test('chunks of any size, none over what a stored block holds', async () => {
        const sizes = [0, 1, 65_535, 0, 65_536, 200_000, 0];
        const chunks = sizes.map((size, index) => new Uint8Array(size).fill(index + 1));
        const parts = await Array.fromAsync(streamZip(each([file('big.bin', each(chunks))])));
        expect(parts.filter((part) => part.length === 0)).toEqual([]);
        const zip = Buffer.concat(parts);
        expect(Buffer.from(openZip(zip).read('big.bin') ?? [])).toEqual(Buffer.concat(chunks));

        const blocks: number[] = [];
        let at = 30 + 'big.bin'.length + 20;
        for (; zip[at] === 0; at += 5 + zip.readUInt16LE(at + 1)) {
            expect(zip.readUInt16LE(at + 3)).toBe(0xffff - zip.readUInt16LE(at + 1));
            blocks.push(zip.readUInt16LE(at + 1));
        }
        expect(blocks).toEqual([1, 65_535, 65_535, 1, 65_535, 65_535, 65_535, 3395]);
    });

    test('an empty stream, an empty file and an empty folder', async () => {
        const reader = openZip(await zipOf([file('stream.txt', each([])), file('file.txt'), file('Empty folder/')]));
        expect(reader.names()).toEqual(['stream.txt', 'file.txt', 'Empty folder/']);
        for (const name of reader.names()) expect(reader.read(name)).toHaveLength(0);
        expect(reader.entry('Empty folder/')?.method).toBe(0);
    });

    test('an archive without entries', async () => {
        expect(openZip(await zipOf([])).names()).toEqual([]);
    });

    test('a name in another script and a deep path, flagged as UTF-8 only where it is not ASCII', async () => {
        const names = ["Föto's 🎉.txt", 'Photos/2026/Summer/beach.jpg'];
        const zip = await zipOf([file(names[0], each([bytesOf('one')])), file(names[1], bytesOf('two'))]);
        expect(openZip(zip).names()).toEqual(names);
        const headers = centralHeaders(zip);
        expect(headers.map(({ name }) => name)).toEqual(names);
        expect(headers.map(({ at }) => zip.readUInt16LE(at + 8))).toEqual([0x0808, 0]);
        expect(headers.map(({ offset }) => zip.readUInt16LE(offset + 6))).toEqual([0x0808, 0]);
    });

    test('Unix modes a reader can open: 0644 for a file, 0755 for a folder', async () => {
        const zip = await zipOf([file('a.txt', bytesOf('a')), file('b.txt', each([])), file('c/')]);
        const headers = centralHeaders(zip);
        expect(headers.map(({ at }) => zip[at + 5])).toEqual([3, 3, 3]);
        expect(headers.map(({ at }) => zip.readUInt16LE(at + 40).toString(8))).toEqual(['100644', '100644', '40755']);
    });

    test.each([
        ['as given, in UTC', '2026-12-15T10:30:42Z', '2026-12-15T10:30:42'],
        ['before 1980 as the first the format holds', '1969-07-20T20:17:40Z', '1980-01-01T00:00:00'],
        ['after 2107 as the last the format holds', '2108-01-01T00:00:00Z', '2107-12-31T23:59:58'],
    ])('a date %s', async (_, modified, written) => {
        const zip = await zipOf([file('a.txt', bytesOf('a'), new Date(modified))]);
        const [{ at }] = centralHeaders(zip);
        for (const field of [10, at + 12]) {
            const time = zip.readUInt16LE(field);
            const day = zip.readUInt16LE(field + 2);
            const two = (value: number) => String(value).padStart(2, '0');
            const date = [1980 + (day >> 9), two((day >> 5) & 15), two(day & 31)].join('-');
            expect(`${date}T${[time >> 11, (time >> 5) & 63, (time & 31) * 2].map(two).join(':')}`).toBe(written);
        }
    });
});

describe('a zip in the zip', () => {
    // Its data holds every signature a reader on a pipe might look for.
    const inner = async () => zipOf([file('mimetype', bytesOf('x')), file('content.yjs', each([bytesOf('nested')]))]);

    test('keeps its bytes', async () => {
        const nested = await inner();
        const zip = await zipOf([file('inner.zip', each([nested])), file('after.txt', bytesOf('after'))]);
        expect(Buffer.from(openZip(zip).read('inner.zip') ?? [])).toEqual(nested);
    });

    test.skipIf(!Bun.which('bsdtar'))('does not lose a reader on a pipe its place', async () => {
        const nested = await inner();
        const zip = await zipOf([file('inner.zip', each([nested])), file('after.txt', bytesOf('after'))]);
        expect(await run(['bsdtar', '-tf', '-'], zip)).toBe('inner.zip\nafter.txt\n');
    });
});

describe('past what a plain zip holds', () => {
    const python = Bun.which('python3');

    test.skipIf(!python)('70,000 entries, read by another zip reader', async () => {
        const zip = await zipOf(Array.from({ length: 70_000 }, (_, i) => file(`${i}.txt`, bytesOf(`${i}`))));
        // Readers take a wrapped 16-bit count without a word, so the ZIP64 record is checked by hand.
        const end64 = zip.length - 22 - 20 - 56;
        expect(zip.readUInt32LE(end64)).toBe(END64);
        expect(Number(zip.readBigUInt64LE(end64 + 32))).toBe(70_000);
        expect([zip.readUInt16LE(zip.length - 14), zip.readUInt16LE(zip.length - 12)]).toEqual([0xffff, 0xffff]);
        const script = `
import io, sys, zipfile
z = zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
print(len(z.namelist()), z.testzip(), z.read('69999.txt').decode())
`;
        expect(await run(['python3', '-I', '-c', script], zip)).toBe('70000 None 69999\n');
    });

    test.each([
        [65_534, false],
        [65_535, true],
    ])('%i entries, with ZIP64 end records: %p', async (count, zip64) => {
        const zip = await zipOf(Array.from({ length: count }, (_, i) => file(`${i}`)));
        const end = zip.length - 22;
        expect(zip.readUInt16LE(end + 10)).toBe(count);
        expect(zip.readUInt32LE(end - 20) === LOCATOR64).toBe(zip64);
        const directoryEnd = zip.readUInt32LE(end + 16) + zip.readUInt32LE(end + 12);
        expect(directoryEnd).toBe(zip64 ? end - 76 : end);
    });

    test.each([
        [MAX32 - 1, false],
        [MAX32, true],
    ])('an entry at offset %i, with ZIP64 in its directory entry: %p', async (offset, zip64) => {
        const zip = await zipOf([file('a', claiming(offset - 31)), { ...file('b', each([])), size: 0 }]);
        const after = centralHeaders(zip, zip.indexOf('PK\u0001\u0002'))[1];
        expect(after.offset).toBe(offset);
        expect(zip.readUInt16LE(after.at + 6)).toBe(zip64 ? 45 : 20);
        expect(after.extra.toString('hex')).toBe(zip64 ? '01000800ffffffff00000000' : '');
    });

    test.each([
        [MAX32 - 1, false],
        [MAX32, true],
    ])('a directory at offset %i, with ZIP64 end records: %p', async (offset, zip64) => {
        const zip = await zipOf([file('a', claiming(offset - 31))]);
        const end = zip.length - 22;
        expect(zip.readUInt32LE(end + 16)).toBe(offset);
        expect(zip.readUInt32LE(end - 20) === LOCATOR64).toBe(zip64);
        if (zip64) expect(Number(zip.readBigUInt64LE(end - 20 - 8))).toBe(offset);
    });

    // Each full chunk is 64 blocks of 65,535 bytes, 5 bytes of header each, and the last chunk is 61 blocks. With the
    // final block's 2 bytes, a last chunk of 3,932,107 bytes makes 0xfffffffe in all.
    test('a stream said to be small up to the 4 GB its descriptor holds, and no further', async () => {
        function* data(last: number) {
            for (let i = 0; i < 1023; i++) yield claiming(64 * 65_535);
            yield claiming(last);
        }
        const written = async (last: number) => {
            let end = Buffer.alloc(0);
            for await (const bytes of streamZip(each([{ ...file('a', each(data(last))), size: 1 }]))) {
                if (bytes.length === 18) end = Buffer.from(bytes);
            }
            return end.readUInt32LE(2 + 8);
        };
        expect(await written(3_932_107)).toBe(MAX32 - 1);
        await expect(written(3_932_108)).rejects.toThrow('a holds far more than its size says');
    });

    test('an entry and an offset past 4 GB, with ZIP64 only in the fields that need it', async () => {
        const chunk = claiming(4 * 1024 * 1024);
        const repeats = 1025;
        const size = chunk.length * repeats;
        function* data() {
            for (let i = 0; i < repeats; i++) yield chunk;
        }
        const entries = [
            file('first.txt', bytesOf('1')),
            file('big.bin', each(data())),
            file('after.txt', bytesOf('2')),
        ];
        // The big chunks are only counted.
        const small: Buffer[] = [];
        let length = 0;
        for await (const bytes of streamZip(each(entries))) {
            length += bytes.length;
            if (bytes.length < chunk.length) small.push(Buffer.from(bytes));
        }
        const kept = Buffer.concat(small);
        const gap = length - kept.length;
        const headers = centralHeaders(kept, kept.indexOf('PK\u0001\u0002'));
        const bigOffset = 30 + 'first.txt'.length + 1;
        const compressedSize = size + 5 * Math.ceil(chunk.length / 65_535) * repeats + 2;
        const afterOffset = bigOffset + 30 + 'big.bin'.length + 20 + compressedSize + 24;
        expect(headers.map(({ name }) => name)).toEqual(['first.txt', 'big.bin', 'after.txt']);
        const [first, big, after] = headers;

        expect(first.extra).toHaveLength(0);
        expect(kept.readUInt16LE(first.at + 6)).toBe(20);

        expect(kept.readUInt16LE(big.at + 6)).toBe(45);
        expect([kept.readUInt32LE(big.at + 20), kept.readUInt32LE(big.at + 24)]).toEqual([MAX32, MAX32]);
        expect(big.offset).toBe(bigOffset);
        expect([big.extra.readUInt16LE(0), big.extra.readUInt16LE(2), big.extra.length]).toEqual([1, 16, 20]);
        expect(Number(big.extra.readBigUInt64LE(4))).toBe(size);
        expect(Number(big.extra.readBigUInt64LE(12))).toBe(compressedSize);

        expect(kept.readUInt16LE(after.at + 6)).toBe(45);
        expect([kept.readUInt32LE(after.at + 20), kept.readUInt32LE(after.at + 24)]).toEqual([1, 1]);
        expect(after.offset).toBe(MAX32);
        expect([after.extra.readUInt16LE(0), after.extra.readUInt16LE(2), after.extra.length]).toEqual([1, 8, 12]);
        expect(Number(after.extra.readBigUInt64LE(4))).toBe(afterOffset);

        const end = kept.length - 22;
        const end64 = end - 20 - 56;
        const directoryStart = first.at + gap;
        expect(kept.readUInt32LE(end64)).toBe(END64);
        expect(Number(kept.readBigUInt64LE(end64 + 4))).toBe(44);
        expect(Number(kept.readBigUInt64LE(end64 + 24))).toBe(3);
        expect(Number(kept.readBigUInt64LE(end64 + 32))).toBe(3);
        expect(Number(kept.readBigUInt64LE(end64 + 40))).toBe(end64 - first.at);
        expect(Number(kept.readBigUInt64LE(end64 + 48))).toBe(directoryStart);
        expect(kept.readUInt32LE(end - 20)).toBe(LOCATOR64);
        expect(Number(kept.readBigUInt64LE(end - 12))).toBe(end64 + gap);
        expect(kept.readUInt32LE(end - 4)).toBe(1);
        expect(kept.readUInt32LE(end)).toBe(END);
        expect(kept.readUInt16LE(end + 10)).toBe(3);
        expect(kept.readUInt32LE(end + 16)).toBe(MAX32);
    });
});

describe('streamZip stops', () => {
    test.each([
        ['it already wrote', 'a.txt', 'a.txt is zipped twice'],
        ['longer than a header holds', 'é'.repeat(32_768), 'too long'],
    ])('at a name %s, with that entry closed', async (_, name, message) => {
        let closed = 0;
        const data = openData(() => closed++);
        await expect(zipOf([file('a.txt'), file(name, data)])).rejects.toThrow(message);
        expect(closed).toBe(1);
    });

    test('not at the longest name a header holds', async () => {
        expect(openZip(await zipOf([file('a'.repeat(65_535))])).names()).toHaveLength(1);
    });

    test('with the error of an entry that fails halfway, its walk closed', async () => {
        const broken = new Error('The disk is gone');
        const closed: string[] = [];
        async function* data() {
            yield bytesOf('some');
            throw broken;
        }
        async function* walk() {
            try {
                yield file('a.txt', data());
                yield file('never.txt');
            } finally {
                closed.push('walk');
            }
        }
        await expect(Array.fromAsync(streamZip(walk()))).rejects.toBe(broken);
        expect(closed).toEqual(['walk']);
    });

    test('with the error of the walk between two entries', async () => {
        const refused = new Error('No access');
        async function* walk() {
            yield file('a.txt', bytesOf('a'));
            throw refused;
        }
        await expect(Array.fromAsync(streamZip(walk()))).rejects.toBe(refused);
    });

    // Stop 1 is the local header, before the entry's first chunk is asked for, and stop 2 its first chunk.
    test.each([1, 2])('when its reader ends at part %i of an entry, the entry closed before the walk', async (stop) => {
        const closed: string[] = [];
        const data = openData(() => closed.push('entry'));
        async function* walk() {
            try {
                yield file('a.txt', data);
            } finally {
                closed.push('walk');
            }
        }
        const zip = streamZip(walk());
        for (let part = 0; part < stop; part++) await zip.next();
        await zip.return(undefined);
        expect(closed).toEqual(['entry', 'walk']);
        expect(await zip.next()).toEqual({ done: true, value: undefined });
    });

    test('midway, and the open entry runs its finally', async () => {
        let open = false;
        async function* data() {
            open = true;
            try {
                while (true) yield bytesOf('more');
            } finally {
                open = false;
            }
        }
        const zip = streamZip(each([file('a.txt', data())]));
        await zip.next();
        await zip.next();
        expect(open).toBe(true);
        await zip.return(undefined);
        expect(open).toBe(false);
    });
});
