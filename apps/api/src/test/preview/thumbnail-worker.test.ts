import { afterAll, describe, expect, test } from 'bun:test';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { THUMBNAIL_TIMEOUT_SECONDS } from '../../lib/shared/thumbnail-timeout';
import { rejectionOf } from '../rejection-test-helpers';

const execFileAsync = promisify(execFile);
const TMP_DIR = path.join(os.tmpdir(), `eigen-thumbnail-worker-test-${crypto.randomUUID()}`);

// exiftool-vendored ships the binary the worker's fallback shells out to.
const { exiftool } = await import('exiftool-vendored');
const EXIFTOOL_BIN = await exiftool.exiftoolPath();

// Every in-memory avatar conversion (contact photos, team logos) passes the one pathId 'avatar'.
const AVATAR_OPTIONS = { maxSize: 512, quality: 80, fit: 'cover' } as const;

afterAll(() => {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

// A JPEG only exiftool can read: a real EXIF thumbnail in the given color plus a truncated scan, so sharp's
// own decode fails and the worker falls through to the exiftool fallback — its only path that needs a file
// on disk. The color makes each conversion's output traceable back to its own input.
async function thumbnailOnlyJpeg(name: string, background: { r: number; g: number; b: number }): Promise<Buffer> {
    fs.mkdirSync(TMP_DIR, { recursive: true });
    const thumbPath = path.join(TMP_DIR, `${name}-thumb.jpg`);
    const carrierPath = path.join(TMP_DIR, `${name}.jpg`);
    await sharp({ create: { width: 16, height: 16, channels: 3, background } })
        .jpeg()
        .toFile(thumbPath);
    await sharp({ create: { width: 64, height: 64, channels: 3, background } })
        .jpeg()
        .toFile(carrierPath);
    await execFileAsync(EXIFTOOL_BIN, ['-overwrite_original', `-ThumbnailImage<=${thumbPath}`, carrierPath]);

    const carrier = fs.readFileSync(carrierPath);
    return carrier.subarray(0, carrier.length - 30);
}

async function firstPixel(data: Buffer): Promise<{ r: number; g: number; b: number }> {
    const raw = await sharp(data).raw().toBuffer();
    return { r: raw.readUInt8(0), g: raw.readUInt8(1), b: raw.readUInt8(2) };
}

describe('thumbnail worker scratch files', () => {
    test('concurrent conversions keep their own bytes and write nothing to the CWD', async () => {
        const red = await thumbnailOnlyJpeg('red', { r: 220, g: 20, b: 20 });
        const blue = await thumbnailOnlyJpeg('blue', { r: 20, g: 20, b: 220 });
        // If sharp could decode these the conversions would never reach the fallback and prove nothing.
        expect(await rejectionOf(sharp(red).metadata())).toBeInstanceOf(Error);
        expect(await rejectionOf(sharp(blue).metadata())).toBeInstanceOf(Error);

        fs.writeFileSync(path.join(TMP_DIR, 'red.source'), red);
        fs.writeFileSync(path.join(TMP_DIR, 'blue.source'), blue);

        // A Worker reads TMPDIR from its process's start, and parallel test files convert in the shared one.
        const cwd = fs.mkdtempSync(path.join(TMP_DIR, 'cwd-'));
        const tmpdir = fs.mkdtempSync(path.join(TMP_DIR, 'tmp-'));
        const script = `
            const { generateImagePreview } = await import(process.env.THUMBNAILS);
            const convert = async (source, name) => {
                const bytes = Buffer.from(await Bun.file(source).arrayBuffer());
                const options = JSON.parse(process.env.OPTIONS);
                const result = await generateImagePreview(bytes, 'image/jpeg', name, 'avatar', options);
                return result && result.data.toString('base64');
            };
            const results = await Promise.all([convert(process.env.RED, 'red.jpg'), convert(process.env.BLUE, 'blue.jpg')]);
            console.log(JSON.stringify(results));
        `;
        const child = Bun.spawn([process.execPath, '-e', script], {
            cwd,
            env: {
                ...process.env,
                TMPDIR: tmpdir,
                THUMBNAILS: Bun.resolveSync('../../lib/shared/thumbnails', import.meta.dir),
                OPTIONS: JSON.stringify(AVATAR_OPTIONS),
                RED: path.join(TMP_DIR, 'red.source'),
                BLUE: path.join(TMP_DIR, 'blue.source'),
            },
        });
        const cwdSeen = new Set<string>();
        const poll = setInterval(() => {
            for (const name of fs.readdirSync(cwd)) cwdSeen.add(name);
        }, 2);
        const [redData, blueData]: (string | null)[] = JSON.parse(await new Response(child.stdout).text());
        clearInterval(poll);

        expect([...cwdSeen]).toEqual([]);
        // Each conversion scratches in a folder of its own instead, which is gone when it ends.
        expect(fs.readdirSync(tmpdir)).toEqual([]);
        if (redData === null || blueData === null)
            throw new Error(`a conversion had no preview: ${[redData, blueData]}`);
        const redPixel = await firstPixel(Buffer.from(redData, 'base64'));
        const bluePixel = await firstPixel(Buffer.from(blueData, 'base64'));
        expect(redPixel.r).toBeGreaterThan(150);
        expect(redPixel.b).toBeLessThan(100);
        expect(bluePixel.b).toBeGreaterThan(150);
        expect(bluePixel.r).toBeLessThan(100);
    });
});

// The stubs stand in for ffprobe and ffmpeg, so a test decides when an ffmpeg ends. The conversions run in a child with
// a temp folder of its own, as parallel test files convert in the shared one.
describe('video scratch files', () => {
    // `ffmpeg` is a shell script with two helpers: write_frame copies the video, which is its own frame, to the output,
    // and wait_for waits until a file is there.
    async function convertWithStubs(videos: Record<string, Buffer>, ffmpeg: string, script: string) {
        fs.mkdirSync(TMP_DIR, { recursive: true });
        const dir = fs.mkdtempSync(path.join(TMP_DIR, 'video-'));
        for (const folder of ['bin', 'tmp', 'thumbs']) fs.mkdirSync(path.join(dir, folder));
        for (const [name, frame] of Object.entries(videos)) fs.writeFileSync(path.join(dir, name), frame);
        const stubs = {
            ffprobe: `echo '{"streams":[{"width":16,"height":16}],"format":{"duration":"2"}}'`,
            ffmpeg: [
                '[ "$1" = "-version" ] && exit 0',
                'video=$6; for out in "$@"; do :; done',
                'write_frame() { cp "$video" "$out" && touch "$video.written"; }',
                'wait_for() { while [ ! -e "$1" ]; do sleep 0.01; done; }',
                ffmpeg,
            ].join('\n'),
        };
        for (const [name, body] of Object.entries(stubs)) {
            fs.writeFileSync(path.join(dir, 'bin', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
        }
        const thumbnail = `
            const { saveThumbnail } = await import(process.env.THUMBNAILS);
            const thumbnail = async (video) => {
                const signal = new AbortController().signal;
                const result = await saveThumbnail('thumbs', 'path-id', process.cwd() + '/' + video, 'video/mp4', video, signal);
                return result && result.data.toString('base64');
            };
        `;
        const child = Bun.spawn([process.execPath, '-e', `${thumbnail}${script}\nprocess.exit(0);`], {
            cwd: dir,
            env: {
                ...process.env,
                PATH: `${path.join(dir, 'bin')}:${process.env['PATH']}`,
                TMPDIR: path.join(dir, 'tmp'),
                THUMBNAILS: Bun.resolveSync('../../lib/shared/thumbnails', import.meta.dir),
            },
            stderr: 'ignore',
        });
        const output: (string | null)[] = JSON.parse(await new Response(child.stdout).text());
        const left = ['tmp', 'thumbs'].flatMap((folder) => fs.readdirSync(path.join(dir, folder)));
        return { output, left };
    }

    const solidJpeg = (background: { r: number; g: number; b: number }) =>
        sharp({ create: { width: 16, height: 16, channels: 3, background } })
            .jpeg()
            .toBuffer();

    // The red ffmpeg ends only once the blue one has written its frame, so in a file they shared red would read blue.
    test('two versions of one video at once each keep their own frame', async () => {
        const red = await solidJpeg({ r: 220, g: 20, b: 20 });
        const blue = await solidJpeg({ r: 20, g: 20, b: 220 });
        const { output, left } = await convertWithStubs(
            { red, blue },
            `case "$video" in
                */red) write_frame; wait_for blue.written ;;
                */blue) wait_for red.written; write_frame; wait_for red.read ;;
            esac`,
            `
            const red = thumbnail('red').finally(() => Bun.write('red.read', ''));
            console.log(JSON.stringify(await Promise.all([red, thumbnail('blue')])));
            `,
        );

        const [ofRed, ofBlue] = output;
        if (!ofRed || !ofBlue) throw new Error('a version had no thumbnail');
        expect((await firstPixel(Buffer.from(ofRed, 'base64'))).r).toBeGreaterThan(150);
        expect((await firstPixel(Buffer.from(ofBlue, 'base64'))).b).toBeGreaterThan(150);
        expect(left).toEqual(['path-id.webp']);
    });

    // The Worker is terminated while its ffmpeg still runs, so nothing in the Worker cleans up. The test fires the
    // timeout itself, once the frame is there.
    test('a conversion that times out leaves nothing behind', async () => {
        const { output, left } = await convertWithStubs(
            { slow: await solidJpeg({ r: 20, g: 220, b: 20 }) },
            'write_frame; exec sleep 3',
            `
            let timeOut;
            const { setTimeout } = globalThis;
            globalThis.setTimeout = (fn, ms) => (ms === ${THUMBNAIL_TIMEOUT_SECONDS * 1000} ? (timeOut = fn) : setTimeout(fn, ms));
            const slow = thumbnail('slow');
            while (!(await Bun.file('slow.written').exists())) await Bun.sleep(5);
            timeOut();
            console.log(JSON.stringify([await slow]));
            `,
        );

        expect(output).toEqual([null]);
        expect(left).toEqual([]);
    });
});

// terminate() stops the Worker and the timers that kill exiftool, not exiftool itself, so its calls must end by a
// deadline of their own before the Worker's.
describe('exiftool deadline', () => {
    test('a hung exiftool is killed at the deadline, and no call starts after it', async () => {
        fs.mkdirSync(TMP_DIR, { recursive: true });
        const bin = fs.mkdtempSync(path.join(TMP_DIR, 'bin-'));
        const source = path.join(bin, 'photo.raw');
        fs.writeFileSync(source, 'not an image');
        // A -ver answers, so the fake is the binary the fallback picks; a call on the source hangs, any other has no preview.
        fs.writeFileSync(
            path.join(bin, 'exiftool'),
            `#!/bin/sh\nif [ "$1" = "-ver" ]; then echo 13.0; exit 0; fi\nif [ "$3" != "${source}" ]; then exit 0; fi\nexec sleep 30\n`,
            { mode: 0o755 },
        );
        // A first call without a preview caches the -ver probe, so the short deadline covers only the hung call. The
        // wrapper reads each pid at spawn, so a fake killed before its shell ran still counts.
        const script = `
            const childProcess = require('node:child_process');
            const { promisify } = require('node:util');
            const execFileAsync = promisify(childProcess.execFile);
            const execFile = childProcess.execFile;
            const spawned = [];
            childProcess.execFile = Object.assign((...args) => execFile(...args), {
                [promisify.custom]: (file, args, options) => {
                    const call = execFileAsync(file, args, options);
                    spawned.push({ args, pid: call.child.pid });
                    return call;
                },
            });
            const { extractEmbeddedPreview } = await import(process.env.EXIFTOOL_PREVIEW);
            await extractEmbeddedPreview(process.env.BIN + '/other.raw', process.env.BIN, Date.now() + 60_000);
            spawned.length = 0;
            const started = Date.now();
            const extract = await extractEmbeddedPreview(process.env.SOURCE, process.env.BIN, started + 1000);
            console.log(JSON.stringify({ extract, ms: Date.now() - started, spawned }));
        `;
        const child = Bun.spawn([process.execPath, '-e', script], {
            env: {
                ...process.env,
                PATH: `${bin}:${process.env['PATH']}`,
                EXIFTOOL_PREVIEW: Bun.resolveSync('../../lib/preview/exiftool-preview', import.meta.dir),
                SOURCE: source,
                BIN: bin,
            },
        });
        const { extract, ms, spawned } = JSON.parse(await new Response(child.stdout).text());
        await child.exited;

        expect(extract).toBeNull();
        expect(ms).toBeLessThan(3000);
        const calls: { args: string[]; pid: number }[] = spawned;
        expect(calls.map((call) => call.args)).toEqual([['-b', '-PreviewImage', source]]);
        for (const { pid } of calls) expect(() => process.kill(pid, 0)).toThrow();
    });

    // execFile reads a timeout of 0 as none, so a call at or past the deadline is not made at all, not even the -ver probe.
    test('a deadline already passed spawns nothing', async () => {
        const script = `
            const childProcess = require('node:child_process');
            const execFile = childProcess.execFile;
            const calls = [];
            childProcess.execFile = (...args) => (calls.push(args[1]), execFile(...args));
            const { extractEmbeddedPreview } = await import(process.env.EXIFTOOL_PREVIEW);
            const extract = await extractEmbeddedPreview('photo.raw', process.env.TMP_DIR, Date.now() - 1);
            console.log(JSON.stringify({ extract, calls }));
        `;
        const child = Bun.spawn([process.execPath, '-e', script], {
            env: {
                ...process.env,
                EXIFTOOL_PREVIEW: Bun.resolveSync('../../lib/preview/exiftool-preview', import.meta.dir),
                TMP_DIR,
            },
        });
        const result = JSON.parse(await new Response(child.stdout).text());
        await child.exited;

        expect(result).toEqual({ extract: null, calls: [] });
    });
});
