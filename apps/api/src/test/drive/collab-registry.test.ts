import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { teamOwnerId } from '@workspace/lib/types';
import { CollabDocument } from '../../lib/collab/collab-document';
import { ApiError } from '../../lib/core/errors';
import { getSyntheticTeamUser, TeamHome } from '../../lib/home/team-home';
import { rejectionOf } from '../rejection-test-helpers';
import { getTestContext } from '../setup';
import { eventually } from '../wait-test-helpers';

// Each test builds a team Home of its own, with one document on a team mount.
const homeDirs: string[] = [];

beforeAll(async () => {
    await getTestContext();
});

afterAll(() => {
    for (const dir of homeDirs) rmSync(dir, { recursive: true, force: true });
});

async function homeWithDoc(): Promise<{ home: TeamHome; mountId: string; docId: string }> {
    const owner = teamOwnerId(crypto.randomUUID().replace(/-/g, ''));
    const home = new TeamHome(getSyntheticTeamUser(owner, 'Teardown Team'));
    homeDirs.push(home.homeDir);
    await home.init();
    // A Home built here has had no request, so a release, such as the end of a document's linger, would close it.
    home.touch();
    const { id: mountId } = await home.addMount({ name: 'Teardown' });
    const root = await home.drive.getRootFolder(mountId);
    const doc = await home.drive.create(mountId, root!.id, 'teardown', 'doc', home.user);
    return { home, mountId, docId: doc.id };
}

// A Home's teardown destructs every open collab document, then closes the mounts' databases.
describe('collab documents at Home teardown', () => {
    test('an open that starts after the documents are destructed is refused', async () => {
        const { home, mountId, docId } = await homeWithDoc();
        const [mount] = home.drive.getMounts();
        const closeAllDatabases = mount.closeAllDatabases.bind(mount);
        let lateOpen: unknown = null;
        spyOn(mount, 'closeAllDatabases').mockImplementationOnce(async () => {
            lateOpen = await rejectionOf(home.drive.getCollabDocument(mountId, docId));
            return closeAllDatabases();
        });

        await home.close();

        expect(lateOpen).toBeInstanceOf(ApiError);
        expect(home.drive.hasCollabDocument(mountId, docId)).toBe(false);
    });

    test('an open the teardown aborts is not logged as a failed close', async () => {
        const { home, mountId, docId } = await homeWithDoc();
        let failLoad: ((error: unknown) => void) | undefined;
        const open = spyOn(CollabDocument, 'open').mockImplementationOnce(
            () =>
                new Promise((_, reject) => {
                    failLoad = reject;
                }),
        );
        const opening = home.drive.getCollabDocument(mountId, docId).catch(() => {});
        await eventually(() => failLoad !== undefined, 'the load to start');
        const errors = spyOn(console, 'error');
        try {
            const shutdown = home.close();
            failLoad!(new ApiError(503, 'Storage unavailable'));
            await shutdown;
            await opening;
            expect(errors.mock.calls.some(([message]) => String(message).includes('Failed to close document'))).toBe(
                false,
            );
        } finally {
            errors.mockRestore();
            open.mockRestore();
        }
    });
});
