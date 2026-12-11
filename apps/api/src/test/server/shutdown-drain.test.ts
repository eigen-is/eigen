import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { MountInfo } from '@workspace/lib/types/mount';
import {
    apiFetch,
    completeSetup,
    json,
    killSpawnedApis,
    PROCESS_TEST_TIMEOUT_MS,
    signIn,
    startApi,
    waitForExit,
} from '../api-process-helpers';
import { eventually, TEST_DATA_DIR } from '../setup';

// What a graceful shutdown does with the requests and streams still open when the signal lands. Each test spawns
// `bun src/index.ts`; the second reuses the data root the first set up.

const RUN_DIR = join(TEST_DATA_DIR, 'shutdown-drain');
const BOUNDARY = 'eigen-shutdown-drain';
// Past the upload writer's buffer, so the server has its temp file on disk while the rest of the body is held back.
const HEAD_BYTES = 512 * 1024;

mkdirSync(RUN_DIR, { recursive: true });

const encoder = new TextEncoder();

afterAll(killSpawnedApis);

describe('a graceful shutdown', () => {
    const dataRoot = join(RUN_DIR, 'data');
    const backupsDir = join(RUN_DIR, 'backups');

    test(
        'a request in flight at SIGTERM is answered before the homes close',
        async () => {
            const api = await startApi(dataRoot, backupsDir, 'request-drain');
            await completeSetup(api);
            const admin = await signIn(api);
            const [mount] = await json<MountInfo[]>(await apiFetch(api, `/drive/${admin.id}/mounts`, admin.token));
            const mountId = mount.id;
            const root = await json<DrivePath>(await apiFetch(api, `/drive/${admin.id}/${mountId}/root`, admin.token));

            // The upload streams its body, so the request stays in flight until the test writes the rest of it.
            const body = new TransformStream<Uint8Array, Uint8Array>();
            const writer = body.writable.getWriter();
            const answer = apiFetch(api, `/drive/${admin.id}/${mountId}/file/${root.id}`, admin.token, {
                method: 'POST',
                headers: { 'Content-Type': `multipart/form-data; boundary=${BOUNDARY}` },
                body: body.readable,
            });
            writer.write(
                encoder.encode(
                    `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="held.bin"\r\n` +
                        'Content-Type: application/octet-stream\r\n\r\n',
                ),
            );
            writer.write(new Uint8Array(HEAD_BYTES));
            // The handler is streaming into its temp file, so the request is past routing and holds its home.
            const tempFiles = new Bun.Glob(`home/${admin.id}/**/${mountId}/tmp/*`);
            await eventually(
                async () => (await Array.fromAsync(tempFiles.scan({ cwd: dataRoot }))).length > 0 || undefined,
                'the upload temp file',
                10_000,
            );

            api.proc.kill('SIGTERM');
            await eventually(
                async () => api.log().includes('SIGTERM received') || undefined,
                'the SIGTERM line',
                10_000,
            );
            writer.write(encoder.encode(`\r\n--${BOUNDARY}--\r\n`));
            writer.close();

            const uploaded = await json<DrivePath[]>(await answer);
            expect(uploaded.map((item) => item.name)).toEqual(['held.bin']);
            await waitForExit(api, 'of SIGTERM');
            expect(api.proc.exitCode).toBe(0);
            expect(api.log()).not.toContain('Database not open');
        },
        PROCESS_TEST_TIMEOUT_MS,
    );

    test(
        'an open event stream does not hold the shutdown',
        async () => {
            const api = await startApi(dataRoot, backupsDir, 'stream-drain');
            const admin = await signIn(api);
            const res = await apiFetch(api, `/sse/${admin.id}/events`, admin.token);
            const reader = res.body?.getReader();
            if (!reader) throw new Error(`the stream answered ${res.status} with no body`);
            // The first event comes once the stream holds its home.
            expect((await reader.read()).done).toBe(false);

            api.proc.kill('SIGTERM');
            while (!(await reader.read()).done) {}
            await waitForExit(api, 'of SIGTERM');
            expect(api.proc.exitCode).toBe(0);
            expect(api.log()).not.toContain('[shutdown] gave up waiting for requests');
        },
        PROCESS_TEST_TIMEOUT_MS,
    );
});
