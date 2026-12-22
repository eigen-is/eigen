// A trial, not a promise: where a call's chat in a mount of its own shows up outside the call, and what is left of it.
// It prints a table. TRIAL_MOUNT=ordinary shows the same chat in a mount that is not hidden.

import { beforeAll, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DRIVE_MIME_CHAT } from '@workspace/lib/types/drive';
import { snapshotHome } from '../../lib/backup/snapshot-home';
import { getHome } from '../../lib/home';
import { getUserById } from '../../lib/user';
import { referenceOfUser } from '../../lib/user/references';
import type { TestUser } from '../setup';
import { assertJson, call, collectSSE, createTestGuest, ensureServer, freshUser, sendJson } from '../setup';
import { TEST_DATA_DIR } from '../test-env';
import { webdavRequest } from '../webdav/setup';

const M = process.env['TRIAL_MOUNT'] ?? 'calls';
let anna: TestUser, tom: TestUser, kim: TestUser, gus: TestUser;
beforeAll(async () => {
    await ensureServer();
    [anna, tom, kim] = await Promise.all([freshUser('Anna'), freshUser('Tom'), freshUser('Kim')]);
    gus = await createTestGuest('Gus');
});

test('a chat in a mount of its own', async () => {
    const home = await getHome(anna.id);
    const drive = home.drive;
    await drive.addMount({ id: M, name: 'Calls', storageType: 'local', isDefault: false });
    const owner = (await getUserById(anna.id))!;
    const root = await drive.getRootFolder(M);
    const chat = await drive.create(M, root.id, 'zebracall', 'chat', owner);
    const url = `/chat/${anna.id}/${M}/${chat.id}/messages`;
    const post = (who: TestUser, content: string) => sendJson(who.sessionToken, 'POST', url, { content });
    const out: Record<string, unknown> = {};

    out['works: refused before joining'] = (await post(tom, 'no')).status;
    for (const who of [tom, gus]) {
        const user = (await getUserById(who.id))!;
        const add = [{ id: referenceOfUser(user), read: true, write: true }];
        await drive.updateACLDelta(M, chat.id, { add }, user, { suppressShareEmail: 'all' });
    }
    const [annaTab, tomTab] = await Promise.all([collectSSE(anna.id), collectSSE(tom.id)]);
    const sent = await assertJson<{ id: string }>(await post(tom, 'zebraword from Tom'));
    await assertJson(await post(gus, 'zebraword from the guest'));
    await assertJson(await post(anna, 'hello'));
    out['works: edit'] = (
        await sendJson(tom.sessionToken, 'PATCH', `${url}/${sent.id}`, { content: 'zebraword, edited' })
    ).status;
    const read = JSON.stringify(await assertJson(await call(gus, 'GET', url)));
    out['works: guest reads all three'] = ['edited', 'from the guest', 'hello'].every((text) => read.includes(text));
    out['works: colleague outside the call'] = (await call(kim, 'GET', url)).status;
    const inTab = (tab: typeof annaTab) =>
        tab.events.filter((event) => JSON.stringify(event).includes(chat.id)).map((e) => e.type);
    await Bun.sleep(300);
    out['live: Anna'] = [...new Set(inTab(annaTab))].join(' ');
    out['live: Tom'] = [...new Set(inTab(tomTab))].join(' ');

    const shows = async (who: TestUser, path: string) => {
        const response = await call(who, 'GET', path);
        const text = await response.text();
        return response.ok ? text.includes(chat.id) || text.includes(`"id":"${M}"`) : `HTTP ${response.status}`;
    };
    for (const [name, who] of [
        ['Anna', anna],
        ['Tom', tom],
        ['guest', gus],
    ] as const) {
        out[`${name}: mounts`] = await shows(who, `/drive/${who.id}/mounts`);
        out[`${name}: chat list`] = await shows(
            who,
            `/drive/${who.id}/mime/${encodeURIComponent(DRIVE_MIME_CHAT.replace('/', '-'))}?teams=1`,
        );
        out[`${name}: shared with me`] = await shows(who, `/drive/${who.id}/shared/with-me`);
        out[`${name}: shared by me`] = await shows(who, `/drive/${who.id}/shared/by-me`);
        out[`${name}: watches`] = await shows(who, `/drive/${who.id}/watches?all=1`);
        out[`${name}: bell`] = await shows(who, `/notifications/${who.id}`);
        if (who === gus) continue;
        out[`${name}: recent`] = await shows(who, `/drive/${who.id}/recent`);
        out[`${name}: search`] = await shows(who, `/search/${who.id}?q=zebra&teams=1`);
        const others = who === anna ? tom : anna;
        out[`${name}: Start chat finds it`] = await shows(who, `/chat/${who.id}/rooms/by-members?members=${others.id}`);
    }
    const dav = await webdavRequest(anna.email, 'PROPFIND', `/webdav/${anna.id}/${M}/`, { headers: { Depth: '1' } });
    out['WebDAV by address'] = `${dav.status} ${(await dav.text()).includes('zebracall')}`;
    const target = mkdtempSync(join(TEST_DATA_DIR, 'trial-'));
    const manifest = await snapshotHome(home, target);
    out['backup'] = manifest.entries.some((entry) => entry.path.includes(`mounts/${M}`));

    await drive.deletePath(M, chat.id, owner);
    await drive.permanentlyDelete(M, chat.id, owner);
    await Bun.sleep(300);
    out['after: Tom reads'] = (await call(tom, 'GET', url)).status;
    out['after: Tom shared with me'] = await shows(tom, `/drive/${tom.id}/shared/with-me`);
    out['after: Tom bell'] = await shows(tom, `/notifications/${tom.id}`);
    out['after: Anna recent'] = await shows(anna, `/drive/${anna.id}/recent`);
    const data = join(home.homeDir, 'mounts', M, 'data');
    out['after: files left'] = existsSync(data) ? readdirSync(data, { recursive: true }).join(' ') : 'none';
    annaTab.stop();
    tomTab.stop();
    console.log(
        Object.entries(out)
            .map(([key, value]) => `${key.padEnd(36)} ${value}`)
            .join('\n'),
    );
    expect(out['works: guest reads all three']).toBe(true);
}, 30_000);
