import { beforeAll, describe, expect, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { SearchResponse } from '@workspace/lib/types/search';
import { eq } from 'drizzle-orm';
import { getPublicConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home';
import { paths } from '../../lib/mount';
import { upsertPathContent } from '../../lib/mount/search-index';
import { flushContentReindex } from '../mount-test-helpers';
import type { TestContext } from '../setup';
import {
    addMember,
    addTeamMount,
    app,
    assertJson,
    authedRequest,
    createTeam,
    driveGet,
    driveUpload,
    firstMountId,
    getTestContext,
} from '../setup';

// Upload a plaintext file with a distinctive name AND body — plaintext bodies get contentDirty at
// upload, so a content reindex sweep on the owning home makes the body FTS-searchable.
async function uploadText(
    token: string,
    ownerId: string,
    mountId: string,
    name: string,
    body: string,
): Promise<DrivePath> {
    const root = await driveGet(token, ownerId, mountId, 'root');
    const file = new File([new TextEncoder().encode(body)], name, { type: 'text/plain' });
    return driveUpload(token, ownerId, mountId, root.id, file);
}

function searchFiles(
    token: string,
    ownerId: string,
    q: string,
    opts: { teams?: boolean; limit?: number } = {},
): Promise<Response> {
    const params = new URLSearchParams({ q, sources: 'file' });
    if (opts.teams) params.set('teams', '1');
    if (opts.limit) params.set('limit', String(opts.limit));
    return authedRequest(token, `/search/${ownerId}?${params.toString()}`);
}

describe('Search team fan-out', () => {
    let ctx: TestContext;
    let team1Owner: string;
    let team2Owner: string;
    let aliceMountId: string;
    let team1MountId: string;
    let team2MountId: string;
    let team1File: DrivePath;
    let team2File: DrivePath;

    beforeAll(async () => {
        ctx = await getTestContext();
        const { orgId } = getPublicConfig();

        // team1: alice + bob; team2: alice only (bob must never see team2 content).
        const team1Id = await createTeam(ctx, orgId, 'Search Fanout Team 1');
        const team2Id = await createTeam(ctx, orgId, 'Search Fanout Team 2');
        team1Owner = teamOwnerId(team1Id);
        team2Owner = teamOwnerId(team2Id);

        await addMember(ctx, team1Id, ctx.alice.user.id);
        await addMember(ctx, team1Id, ctx.bob.user.id);
        await addMember(ctx, team2Id, ctx.alice.user.id);

        await addTeamMount(ctx, team1Id, 'Search Team 1 Drive');
        await addTeamMount(ctx, team2Id, 'Search Team 2 Drive');

        team1MountId = await firstMountId(ctx.alice.user.sessionToken, team1Owner);
        team2MountId = await firstMountId(ctx.alice.user.sessionToken, team2Owner);
        aliceMountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);

        // team1 doc: name token `zephyrquux`, body token `wobblenaut`.
        team1File = await uploadText(
            ctx.alice.user.sessionToken,
            team1Owner,
            team1MountId,
            'zephyrquux-report.txt',
            'this file contains wobblenaut inside the body text',
        );
        // team2 doc: name token `plimsollcap`, body token `grimbold` (bob is not a member).
        team2File = await uploadText(
            ctx.alice.user.sessionToken,
            team2Owner,
            team2MountId,
            'plimsollcap-notes.txt',
            'this file contains grimbold inside the body text',
        );

        // Drain each team home's content reindex queue so the plaintext bodies become searchable.
        await flushContentReindex((await getHome(team1Owner)).drive);
        await flushContentReindex((await getHome(team2Owner)).drive);
    });

    test('a member finds a team doc by NAME and by BODY content via ?teams=1', async () => {
        const byName = await assertJson<SearchResponse>(
            await searchFiles(ctx.alice.user.sessionToken, ctx.alice.user.id, 'zephyrquux', { teams: true }),
        );
        expect(byName.file.some((h) => h.id === team1File.id)).toBe(true);

        const byBody = await assertJson<SearchResponse>(
            await searchFiles(ctx.alice.user.sessionToken, ctx.alice.user.id, 'wobblenaut', { teams: true }),
        );
        expect(byBody.file.some((h) => h.id === team1File.id)).toBe(true);
    });

    test('team content is not returned without the ?teams param', async () => {
        const byName = await assertJson<SearchResponse>(
            await searchFiles(ctx.alice.user.sessionToken, ctx.alice.user.id, 'zephyrquux'),
        );
        expect(byName.file.some((h) => h.id === team1File.id)).toBe(false);

        const byBody = await assertJson<SearchResponse>(
            await searchFiles(ctx.alice.user.sessionToken, ctx.alice.user.id, 'wobblenaut'),
        );
        expect(byBody.file.some((h) => h.id === team1File.id)).toBe(false);
    });

    test('a non-member never sees another team’s content via ?teams=1', async () => {
        // Bob is in team1 only: he sees team1's doc but never team2's (by name or by body).
        const team1Hit = await assertJson<SearchResponse>(
            await searchFiles(ctx.bob.user.sessionToken, ctx.bob.user.id, 'zephyrquux', { teams: true }),
        );
        expect(team1Hit.file.some((h) => h.id === team1File.id)).toBe(true);

        const team2ByName = await assertJson<SearchResponse>(
            await searchFiles(ctx.bob.user.sessionToken, ctx.bob.user.id, 'plimsollcap', { teams: true }),
        );
        expect(team2ByName.file.some((h) => h.id === team2File.id)).toBe(false);

        const team2ByBody = await assertJson<SearchResponse>(
            await searchFiles(ctx.bob.user.sessionToken, ctx.bob.user.id, 'grimbold', { teams: true }),
        );
        expect(team2ByBody.file.some((h) => h.id === team2File.id)).toBe(false);
    });

    test('searching another user’s ownerId with ?teams=1 is rejected with 403', async () => {
        const res = await searchFiles(ctx.bob.user.sessionToken, ctx.alice.user.id, 'zephyrquux', { teams: true });
        expect(res.status).toBe(403);
    });

    test('the combined result respects the requested limit', async () => {
        // Three files sharing one token across personal + both teams; a limit of 2 must trim the merge.
        const token = 'quaxlimittoken';
        await uploadText(ctx.alice.user.sessionToken, ctx.alice.user.id, aliceMountId, `${token}-a.txt`, 'body');
        await uploadText(ctx.alice.user.sessionToken, team1Owner, team1MountId, `${token}-b.txt`, 'body');
        await uploadText(ctx.alice.user.sessionToken, team2Owner, team2MountId, `${token}-c.txt`, 'body');

        const data = await assertJson<SearchResponse>(
            await searchFiles(ctx.alice.user.sessionToken, ctx.alice.user.id, token, { teams: true, limit: 2 }),
        );
        expect(data.file.length).toBe(2);
    });

    test('mail results are unaffected by the ?teams param', async () => {
        const eml = [
            'From: sender@example.com',
            'To: alice@test.eigen.is',
            'Subject: Zaphodmail fanout probe',
            '',
            'body text',
        ].join('\r\n');
        const delivered = await app.handle(
            new Request('http://localhost/mail/deliver/alice@test.eigen.is', {
                method: 'POST',
                headers: { 'Content-Type': 'message/rfc822' },
                body: new TextEncoder().encode(eml).buffer,
            }),
        );
        // The deliver route answers once the message is indexed.
        expect(delivered.status).toBe(200);

        // Same query, default sources (mail + file), with and without the team fan-out.
        const withoutTeams = await assertJson<SearchResponse>(
            await authedRequest(ctx.alice.user.sessionToken, `/search/${ctx.alice.user.id}?q=zaphodmail`),
        );
        const withTeams = await assertJson<SearchResponse>(
            await authedRequest(ctx.alice.user.sessionToken, `/search/${ctx.alice.user.id}?q=zaphodmail&teams=1`),
        );
        expect(withoutTeams.mail.some((h) => h.subject === 'Zaphodmail fanout probe')).toBe(true);
        // The teams param touches only the file source — the mail array must be identical.
        expect(withTeams.mail).toEqual(withoutTeams.mail);
    });
});

describe('The order of file hits across drives', () => {
    let ctx: TestContext;
    // A team with two drives, and one with a single drive.
    let twoDrives: string;
    let oneDrive: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        twoDrives = await newTeam(['First', 'Second']);
        oneDrive = await newTeam(['Only']);
    });

    async function newTeam(drives: string[]): Promise<string> {
        const teamId = await createTeam(ctx, getPublicConfig().orgId, `Order ${crypto.randomUUID()}`);
        await addMember(ctx, teamId, ctx.alice.user.id);
        for (const name of drives) await addTeamMount(ctx, teamId, name);
        return teamOwnerId(teamId);
    }

    // A binary type, so the content reindex leaves the body written here alone.
    async function seed(ownerId: string, drive: number, name: string, year: number, body = ''): Promise<void> {
        const mount = (await getHome(ownerId)).drive.getMounts()[drive];
        const id = await mount.touchFile((await mount.getRootFolder()).id, name, 'application/octet-stream');
        upsertPathContent(mount, id, body);
        await mount.db
            .update(paths)
            .set({ updatedAt: new Date(`${year}-01-01T00:00:00Z`) })
            .where(eq(paths.id, id));
    }

    test('an old exact name in one drive makes the cut before newer files of another that hold the word', async () => {
        await seed(twoDrives, 0, 'Quorlimat.bin', 2020);
        for (const year of [2023, 2024, 2025]) await seed(twoDrives, 1, `body-${year}.bin`, year, 'quorlimat');
        const { drive } = await getHome(twoDrives);
        const hits = drive.search({ q: 'quorlimat', limit: 2 });
        expect(hits.map((hit) => [hit.path.name, hit.match])).toEqual([
            ['Quorlimat.bin', 'exact-stem'],
            ['body-2025.bin', 'body'],
        ]);
    });

    test.each([
        ['budget.txt', 'budget.txt.bak', 2030],
        ['zebra.txt', 'zebra.txt.bak', 2010],
        ['mango', 'mango.txt', 2030],
    ])('%s in one drive comes before %s of %p in another, for one home and for teams', async (name, longer, year) => {
        await seed(twoDrives, 0, name, 2020);
        await seed(twoDrives, 1, longer, year);
        const { drive } = await getHome(twoDrives);
        expect(drive.search({ q: name, limit: 1 })[0]?.path.name).toBe(name);

        await seed(ctx.alice.user.id, 0, longer, year);
        const { sessionToken, id } = ctx.alice.user;
        const res = await searchFiles(sessionToken, id, name, { teams: true, limit: 1 });
        const { file } = await assertJson<SearchResponse>(res);
        expect(file.map((path) => path.name)).toEqual([name]);
    });

    test('names come before bodies, and the newest first within each', async () => {
        await seed(twoDrives, 0, 'fremdol plan.bin', 2021);
        await seed(twoDrives, 1, 'fremdol notes.bin', 2022);
        await seed(twoDrives, 0, 'fremdol list.bin', 2023);
        await seed(twoDrives, 1, 'later.bin', 2025, 'fremdol');
        await seed(twoDrives, 0, 'latest.bin', 2026, 'fremdol');
        const { drive } = await getHome(twoDrives);
        expect(drive.search({ q: 'fremdol', limit: 10 }).map((hit) => hit.path.name)).toEqual([
            'fremdol list.bin',
            'fremdol notes.bin',
            'fremdol plan.bin',
            'latest.bin',
            'later.bin',
        ]);
    });

    test('an old exact name in a team drive comes first of the hits of every home', async () => {
        await seed(oneDrive, 0, 'Vexalorn.bin', 2020);
        await seed(twoDrives, 0, 'team.bin', 2024, 'vexalorn');
        await seed(ctx.alice.user.id, 0, 'own.bin', 2025, 'vexalorn');
        const { sessionToken, id } = ctx.alice.user;
        const res = await searchFiles(sessionToken, id, 'vexalorn', { teams: true, limit: 2 });
        const { file } = await assertJson<SearchResponse>(res);
        expect(file.map((path) => path.name)).toEqual(['Vexalorn.bin', 'own.bin']);
    });
});
