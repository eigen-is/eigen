import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DrivePath } from '@workspace/lib/types/drive';
import pkg from '../../../../../package.json' with { type: 'json' };
import { SERVER_DATABASES, SERVER_DIR, SERVER_FILES, SERVER_RUNTIME_FILES } from '../../lib/config/paths';
import { apiFetch, completeSetup, json, killSpawnedApis, signIn, startApi, stopApi } from '../api-process-helpers';
import { runSlow } from '../test-env';

// A server backup takes data/server/ by name, so a file a boot writes that no list names would be lost in a
// restore. The API runs as a child on a fresh data root under the temp dir: short enough for control.sock to
// land in data/server/ (a Unix socket path is capped at 104 bytes on macOS), as it does in development. Starting it
// takes seconds, past bun's 5 s on a busy machine, so the file runs on CI or on request.
// SQLite's journal, WAL and shared-memory files belong to the database they sit beside.
const SQLITE_SIDECAR = /-(?:journal|wal|shm)$/;

describe.skipIf(!runSlow)('the files of data/server/', () => {
    const root = mkdtempSync(join(tmpdir(), 'eigen-sf-'));
    const dataRoot = join(root, 'data');
    const serverDir = join(dataRoot, SERVER_DIR);
    const seen = new Set<string>();

    const collect = () => {
        for (const name of readdirSync(serverDir)) seen.add(name.replace(SQLITE_SIDECAR, ''));
    };

    beforeAll(async () => {
        const api = await startApi(dataRoot, join(root, 'backups'), 'api');
        collect();

        await completeSetup(api);
        // Open eigen.db with a share that writes the share registry, as a member's sign-up no longer reads it.
        const admin = await signIn(api);
        const driveRoot = await json<DrivePath>(await apiFetch(api, `/drive/${admin.id}/default/root`, admin.token));
        const headers = { 'Content-Type': 'application/json' };
        const folder = await json<DrivePath>(
            await apiFetch(api, `/drive/${admin.id}/default/folder/${driveRoot.id}`, admin.token, {
                method: 'POST',
                headers,
                body: JSON.stringify({ folderName: 'Shared' }),
            }),
        );
        await json(
            await apiFetch(api, `/drive/${admin.id}/default/path/${folder.id}/acl`, admin.token, {
                method: 'PUT',
                headers,
                body: JSON.stringify({ add: [{ id: 'jan@other.example', read: true, write: false }] }),
            }),
        );
        // Open waitlist.db and make avatars/, which nothing does at boot.
        await fetch(`${api.base}/p/invite/none`);
        await fetch(`${api.base}/p/avatar/${admin.id}`);
        collect();

        await stopApi(api, 'SIGTERM');
        collect();
    });

    afterAll(async () => {
        await killSpawnedApis();
        rmSync(root, { recursive: true, force: true });
    });

    test('every database a boot opens is a server database', () => {
        const databases = [...seen].filter((name) => name.endsWith('.db'));
        expect(databases.toSorted()).toEqual(Object.values(SERVER_DATABASES).toSorted());
    });

    test('every other file is captured by name or never captured', () => {
        const named = new Set<string>([...Object.values(SERVER_FILES), ...Object.values(SERVER_RUNTIME_FILES)]);
        expect([...seen].filter((name) => !name.endsWith('.db') && !named.has(name))).toEqual([]);
    });

    test('a boot writes one started line with the version', () => {
        const day = new Date().toISOString().slice(0, 10);
        const lines = readFileSync(join(serverDir, SERVER_FILES.securityLog, `${day}.jsonl`), 'utf8')
            .split('\n')
            .filter((line) => line !== '')
            .map((line) => JSON.parse(line));
        const started = lines.filter((line) => line.kind === 'started');
        expect(started).toEqual([{ at: expect.any(String), kind: 'started', version: pkg.version }]);
    });

    test('the boot left its socket and setup token where the check above sees them', () => {
        expect(seen).toContain(SERVER_RUNTIME_FILES.controlSocket);
        expect(seen).toContain(SERVER_RUNTIME_FILES.setupToken);
    });
});
