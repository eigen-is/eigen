// What the WebDAV suites share: a request as a client sends it, signed in by Basic auth, a folder of the test's own
// in a mount, and a hold that makes concurrent requests all find a name missing before any creates it.

import { expect, spyOn } from 'bun:test';
import type { Drive } from '../../lib/drive/drive';
import { getHome } from '../../lib/home';
import { davRequest } from '../dav-test-helpers';
import { authedRequest } from '../setup';
import { present } from '../wait-test-helpers';

export function webdavRequest(
    email: string,
    method: string,
    path: string,
    options: { headers?: Record<string, string>; body?: BodyInit } = {},
): Promise<Response> {
    return davRequest(method, path, { email, headers: options.headers, body: options.body });
}

// Runs the requests so each finds `pathStr` missing before any goes on, as clients creating one new name at once can.
export async function whenAllFindMissing<T>(
    drive: Drive,
    pathStr: string,
    requests: (() => Promise<T>)[],
): Promise<T[]> {
    const allMissing = Promise.withResolvers<void>();
    let missing = 0;
    const resolvePath = drive.resolvePath.bind(drive);
    const spy = spyOn(drive, 'resolvePath').mockImplementation(async (mountId: string, path: string) => {
        const found = await resolvePath(mountId, path);
        if (path === pathStr && !found && missing < requests.length) {
            if (++missing === requests.length) allMissing.resolve();
            await allMissing.promise;
        }
        return found;
    });
    try {
        return await Promise.all(requests.map((request) => request()));
    } finally {
        allMissing.resolve();
        spy.mockRestore();
    }
}

// /webdav/<ownerId>/ lists no mounts, so this fetches them through the regular drive API.
export async function getDefaultMountId(sessionToken: string, ownerId: string): Promise<string> {
    const res = await authedRequest(sessionToken, `/drive/${ownerId}/mounts`);
    expect(res.status).toBe(200);
    const mounts = (await res.json()) as { id: string }[];
    if (!mounts.length) throw new Error(`No mounts for owner ${ownerId}`);
    return mounts[0].id;
}

export type RunFolder = { href: string; path: string; id: string };

// A folder of the test's own in the mount, so a rerun or a test run before it never meets its names.
export async function runFolder(email: string, ownerId: string, mountId: string): Promise<RunFolder> {
    const name = `run-${crypto.randomUUID()}`;
    const href = `/webdav/${ownerId}/${mountId}/${name}`;
    expect((await webdavRequest(email, 'MKCOL', href)).status).toBe(201);
    const folder = await (await getHome(ownerId)).drive.resolvePath(mountId, `/${name}`);
    return { href, path: `/${name}`, id: present(folder, 'the run folder').id };
}
