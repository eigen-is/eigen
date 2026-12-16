import { beforeAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { mkdtempSync } from 'node:fs';
import * as path from 'node:path';
import { extractVideoFrame, isFfmpegAvailable } from '../../lib/shared/video-thumbnail';

const FIXTURES = path.join(import.meta.dir, '../fixtures');
const TINY = path.join(FIXTURES, 'tiny-video.mp4');
const VERY_SHORT = path.join(FIXTURES, 'very-short-video.mp4');
const TMP_DIR = mkdtempSync('/tmp/eigen-video-thumb-test-');

describe('video-thumbnail', () => {
    let ffmpegAvailable = false;

    beforeAll(async () => {
        fs.mkdirSync(TMP_DIR, { recursive: true });
        ffmpegAvailable = await isFfmpegAvailable();
        if (!ffmpegAvailable) {
            console.warn('[video-thumbnail.test] ffmpeg not installed — skipping tests');
        }
    });

    // Every video test returns early without ffmpeg, so a probe that wrongly says no would leave them all green.
    test('isFfmpegAvailable says whether ffmpeg is on the PATH', () => {
        expect(ffmpegAvailable).toBe(Bun.which('ffmpeg') !== null);
    });

    test('extractVideoFrame returns dims + duration + JPEG buffer from 2s fixture', async () => {
        if (!ffmpegAvailable) return;
        const result = await extractVideoFrame(TINY, TMP_DIR, 'tiny-pathid', Date.now() + 20_000);
        expect({ width: result?.width, height: result?.height }).toEqual({ width: 160, height: 120 });
        expect(result?.duration).toBeGreaterThan(1.9);
        expect(result?.duration).toBeLessThan(2.5);
        // A JPEG opens with the SOI marker.
        expect([...(result?.data.subarray(0, 2) ?? [])]).toEqual([0xff, 0xd8]);
    });

    test('extractVideoFrame falls back to -ss 0 for sub-second video', async () => {
        if (!ffmpegAvailable) return;
        const result = await extractVideoFrame(VERY_SHORT, TMP_DIR, 'short-pathid', Date.now() + 20_000);
        expect({ width: result?.width, height: result?.height }).toEqual({ width: 160, height: 120 });
        expect(result?.duration).toBeGreaterThan(0.3);
        expect(result?.duration).toBeLessThan(1.0);
    });

    test('extractVideoFrame returns null for non-video input', async () => {
        if (!ffmpegAvailable) return;
        const garbage = path.join(TMP_DIR, 'garbage.bin');
        fs.writeFileSync(garbage, Buffer.from('not a video at all'));
        const result = await extractVideoFrame(garbage, TMP_DIR, 'garbage-pathid', Date.now() + 20_000);
        expect(result).toBeNull();
    });

    test('extractVideoFrame returns null for missing file', async () => {
        if (!ffmpegAvailable) return;
        const result = await extractVideoFrame('/does/not/exist.mp4', TMP_DIR, 'missing-pathid', Date.now() + 20_000);
        expect(result).toBeNull();
    });

    // terminate() stops the thumbnail Worker and the timers that kill ffprobe and ffmpeg, not the processes, so their
    // calls must end by a deadline of their own before the Worker's.
    test('a hung ffprobe is killed at the deadline', async () => {
        if (!ffmpegAvailable) return;
        // Opening a FIFO nobody writes to blocks ffprobe until it is killed.
        const fifo = path.join(TMP_DIR, 'hung.mp4');
        Bun.spawnSync(['mkfifo', fifo]);
        const started = Date.now();
        const result = await extractVideoFrame(fifo, TMP_DIR, 'hung-pathid', started + 1000);

        expect(result).toBeNull();
        expect(Date.now() - started).toBeLessThan(3000);
        expect(Bun.spawnSync(['pgrep', '-f', fifo]).stdout.toString()).toBe('');
    });

    test('a deadline already passed gets no frame, even from a good video', async () => {
        if (!ffmpegAvailable) return;
        expect(await extractVideoFrame(TINY, TMP_DIR, 'late-pathid', Date.now() - 1)).toBeNull();
    });
});
