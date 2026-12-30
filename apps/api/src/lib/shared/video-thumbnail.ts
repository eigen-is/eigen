// A video's thumbnail source: ffprobe reads its width, height and duration, and ffmpeg grabs one frame as a JPEG,
// which the thumbnail Worker then resizes like any image. Each call is killed at a deadline the Worker sets before
// its own end, and none starts after it. Without ffmpeg on the host a video simply gets no thumbnail.

import { isRecord } from '@workspace/lib/guards';
import { parseJson } from '@workspace/lib/validation';

export type VideoFrameResult = {
    data: Buffer;
    width: number;
    height: number;
    duration: number;
};

export async function extractVideoFrame(localPath: string, deadline: number): Promise<VideoFrameResult | null> {
    if (!(await isFfmpegAvailable())) return null;

    const probed = await probe(localPath, deadline);
    if (!probed) return null;

    const data = (await extractFrame(localPath, 1, deadline)) ?? (await extractFrame(localPath, 0, deadline));
    return data && { data, ...probed };
}

let cachedAvailable: boolean | null = null;

async function isFfmpegAvailable(): Promise<boolean> {
    if (cachedAvailable !== null) return cachedAvailable;

    try {
        const proc = Bun.spawn(['ffmpeg', '-version'], { stdout: 'pipe', stderr: 'pipe' });
        await proc.exited;
        cachedAvailable = proc.exitCode === 0;
    } catch {
        cachedAvailable = false;
    }

    return cachedAvailable;
}

async function probe(localPath: string, deadline: number): Promise<Omit<VideoFrameResult, 'data'> | null> {
    const run = await runBefore(deadline, [
        'ffprobe',
        '-v',
        'error',
        // A crafted playlist wearing video/mp4 could dereference file://http:// on some builds;
        // pin the input to local files (crypto covers encrypted local segments) before -i.
        '-protocol_whitelist',
        'file,crypto',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height',
        '-show_entries',
        'format=duration',
        '-of',
        'json',
        localPath,
    ]);
    if (run?.exitCode !== 0) return null;
    const parsed = parseJson(run.stdout.toString());
    if (!isRecord(parsed) || !Array.isArray(parsed['streams']) || !isRecord(parsed['format'])) return null;
    const stream: unknown = parsed['streams'][0];
    if (!isRecord(stream)) return null;
    const { width, height } = stream;
    const duration = Number(parsed['format']['duration']);
    if (typeof width !== 'number' || typeof height !== 'number' || !width || !height) return null;
    if (!Number.isFinite(duration) || duration <= 0) return null;
    return { width, height, duration };
}

async function extractFrame(localPath: string, seekSeconds: number, deadline: number): Promise<Buffer | null> {
    const run = await runBefore(deadline, [
        'ffmpeg',
        // Same protocol pin as probe(): keep -i local, before the input.
        '-protocol_whitelist',
        'file,crypto',
        '-ss',
        String(seekSeconds),
        '-i',
        localPath,
        '-frames:v',
        '1',
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        'pipe:1',
    ]);
    return run?.exitCode === 0 && run.stdout.length > 0 ? run.stdout : null;
}

// The call's timer lives in the Worker, which terminate() stops without stopping the child, so `deadline`, a
// Date.now() time, falls before the Worker's end. Null when it has passed: Bun reads a timeout of 0 as none.
async function runBefore(deadline: number, argv: string[]): Promise<{ exitCode: number; stdout: Buffer } | null> {
    const left = deadline - Date.now();
    if (left <= 0) return null;
    const proc = Bun.spawn(argv, { stdout: 'pipe', stderr: 'ignore', timeout: left, killSignal: 'SIGKILL' });
    const [exitCode, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).arrayBuffer()]);
    return { exitCode, stdout: Buffer.from(stdout) };
}
