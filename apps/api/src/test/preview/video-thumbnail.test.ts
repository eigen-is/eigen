import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { mkdtempSync } from 'node:fs';
import * as path from 'node:path';
import { extractVideoFrame } from '../../lib/shared/video-thumbnail';

const FIXTURES = path.join(import.meta.dir, '../fixtures');
const TINY = path.join(FIXTURES, 'tiny-video.mp4');
const VERY_SHORT = path.join(FIXTURES, 'very-short-video.mp4');
const TMP_DIR = mkdtempSync('/tmp/eigen-video-thumb-test-');

describe('video-thumbnail', () => {
    const withFfmpeg = test.skipIf(!Bun.which('ffmpeg'));
    afterAll(() => fs.rmSync(TMP_DIR, { recursive: true, force: true }));

    withFfmpeg('extractVideoFrame returns dims + duration + JPEG buffer from 2s fixture', async () => {
        const result = await extractVideoFrame(TINY, Date.now() + 20_000);
        expect({ width: result?.width, height: result?.height }).toEqual({ width: 160, height: 120 });
        expect(result?.duration).toBeGreaterThan(1.9);
        expect(result?.duration).toBeLessThan(2.5);
        // A JPEG opens with the SOI marker.
        expect([...(result?.data.subarray(0, 2) ?? [])]).toEqual([0xff, 0xd8]);
    });

    withFfmpeg('extractVideoFrame falls back to -ss 0 for sub-second video', async () => {
        const result = await extractVideoFrame(VERY_SHORT, Date.now() + 20_000);
        expect({ width: result?.width, height: result?.height }).toEqual({ width: 160, height: 120 });
        expect(result?.duration).toBeGreaterThan(0.3);
        expect(result?.duration).toBeLessThan(1.0);
    });

    withFfmpeg('extractVideoFrame returns null for non-video input', async () => {
        const garbage = path.join(TMP_DIR, 'garbage.bin');
        fs.writeFileSync(garbage, Buffer.from('not a video at all'));
        const result = await extractVideoFrame(garbage, Date.now() + 20_000);
        expect(result).toBeNull();
    });

    withFfmpeg('extractVideoFrame returns null for missing file', async () => {
        const result = await extractVideoFrame('/does/not/exist.mp4', Date.now() + 20_000);
        expect(result).toBeNull();
    });

    // terminate() stops the thumbnail Worker and the timers that kill ffprobe and ffmpeg, not the processes, so their
    // calls must end by a deadline of their own before the Worker's.
    withFfmpeg('a hung ffprobe is killed at the deadline', async () => {
        // Opening a FIFO nobody writes to blocks ffprobe until it is killed.
        const fifo = path.join(TMP_DIR, 'hung.mp4');
        Bun.spawnSync(['mkfifo', fifo]);
        const started = Date.now();
        const result = await extractVideoFrame(fifo, started + 1000);

        expect(result).toBeNull();
        expect(Date.now() - started).toBeLessThan(3000);
        expect(Bun.spawnSync(['pgrep', '-f', fifo]).stdout.toString()).toBe('');
    });

    withFfmpeg('a deadline already passed gets no frame, even from a good video', async () => {
        expect(await extractVideoFrame(TINY, Date.now() - 1)).toBeNull();
    });
});
