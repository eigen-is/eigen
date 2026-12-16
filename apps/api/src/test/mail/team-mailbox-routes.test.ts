import { afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { MAILBOX_INBOX, MAILBOX_SENT } from '@workspace/lib/constants/mailboxes';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { AttachmentReference } from '@workspace/lib/types/drive-reference';
import { EML_MIME } from '@workspace/lib/types/file-kinds';
import type { DraftAttachmentUpload, Email, EmailSummary } from '@workspace/lib/types/mail';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { SearchResponse } from '@workspace/lib/types/search';
import type { MyTeam, TeamAddress } from '@workspace/lib/types/settings';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { getServerConfig } from '../../lib/config/server-config';
import { getServerSettings, updateServerSettings } from '../../lib/config/server-settings';
import { getTeamHome } from '../../lib/home';
import { atHome, clearHomeRestoring, evictHome, markHomeRestoring } from '../../lib/home/get-home';
import * as mailer from '../../lib/mailer/mailer';
import { mailRouter } from '../../routes/mail';
import { searchRouter } from '../../routes/search';
import { mailboxRows, makeEml } from '../mail-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    addMember,
    app,
    assertJson,
    authedRequest,
    call,
    createTeam,
    createTestGuest,
    createTestUser,
    driveGet,
    driveUpload,
    findOrFail,
    firstMountId,
    getTestContext,
    putDraft,
    TEST_PNG_BYTES,
} from '../setup';

const MB = 1024 * 1024;
const PASSWORD = 'testpassword123';
const CUSTOMER = { value: [{ address: 'customer@external.com', name: '' }], text: 'customer@external.com' };

const NOT_A_MEMBER = 'Not a member of this team';
const NOT_YOURS = 'Access denied: ownerId does not match authenticated user';
const NO_MAILBOX = 'This account has no mailbox here';

const fresh = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;
const freshUser = (name: string) => createTestUser(fresh(name.toLowerCase()), PASSWORD, name);

// The parts a message of the walk carries, in the order of their index.
const PARTS = [
    ['text/plain', 'notes.txt', 'Some notes.'],
    ['text/vcard', 'card.vcf', 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ada Lovelace\r\nN:Lovelace;Ada;;;\r\nEND:VCARD'],
    [EML_MIME, 'attached.eml', makeEml('Attached')],
    [
        'text/calendar',
        'plan.ics',
        'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//x//y//EN\r\nBEGIN:VEVENT\r\nUID:plan@external.com\r\n' +
            'DTSTAMP:20260101T000000Z\r\nDTSTART:20260105T090000Z\r\nSUMMARY:Plan\r\nEND:VEVENT\r\nEND:VCALENDAR',
    ],
];

function messageWithParts(to: string, subject: string): string {
    return [
        'From: sender@external.com',
        `To: ${to}`,
        `Subject: ${subject}`,
        'MIME-Version: 1.0',
        'Content-Type: multipart/mixed; boundary="walk"',
        '',
        '--walk',
        'Content-Type: text/plain',
        '',
        'See the parts.',
        ...PARTS.flatMap(([type, name, body]) => [
            '--walk',
            `Content-Type: ${type}; name="${name}"`,
            `Content-Disposition: attachment; filename="${name}"`,
            'Content-Transfer-Encoding: base64',
            '',
            Buffer.from(body).toString('base64'),
        ]),
        '--walk--',
    ].join('\r\n');
}

async function deliver(to: string, eml: string): Promise<string> {
    const res = await app.handle(
        new Request(`http://localhost/mail/deliver/${to}`, {
            method: 'POST',
            headers: { 'Content-Type': 'message/rfc822' },
            body: new TextEncoder().encode(eml).buffer,
        }),
    );
    expect(res.status).toBe(200);
    return res.text();
}

// A mailbox to walk: a message to read, one to delete for good, and a drive of the caller's to attach from and save to.
type Mailbox = {
    messageId: string;
    spareId: string;
    drive: { ownerId: string; mountId: string; rootId: string };
    emlId: string;
};

type Probe = {
    index?: number;
    query?: string;
    json?: (box: Mailbox) => object;
    body?: () => BodyInit;
};

const fromDrive = ({ drive, emlId }: Mailbox) => ({
    sourceOwnerId: drive.ownerId,
    sourceMountId: drive.mountId,
    sourcePathId: emlId,
});

// Every route that opens a mail account, by its own path. A route that is missing here fails the test below.
const PROBES: Record<string, Probe> = {
    'GET /mail/:ownerId/mailboxes': {},
    'GET /mail/:ownerId/export': {},
    'GET /mail/:ownerId/mailbox/:mailboxPath': {},
    'GET /mail/:ownerId/message/:id': {},
    'GET /mail/:ownerId/message/:id/download': {},
    'PUT /mail/:ownerId/message/move': { json: ({ messageId }) => ({ ids: [messageId], mailbox: 'Archive' }) },
    'PUT /mail/:ownerId/message/flags': { json: ({ messageId }) => ({ ids: [messageId], read: true }) },
    'PUT /mail/:ownerId/message/draft': { json: () => ({ mail: { subject: 'A draft' } }) },
    'POST /mail/:ownerId/message/delete': { json: ({ spareId }) => ({ ids: [spareId] }) },
    'POST /mail/:ownerId/message/draft/attachment': {
        body: () => {
            const form = new FormData();
            form.append('file', new File(['staged'], 'staged.txt', { type: 'text/plain' }));
            return form;
        },
    },
    'POST /mail/:ownerId/message/draft/attachment-from-drive': { json: fromDrive },
    'POST /mail/:ownerId/message/send': { json: () => ({ mail: { subject: 'Sent', text: 'Hi.', to: CUSTOMER } }) },
    'POST /mail/:ownerId/message/:id/attachments/save-to-drive': {
        json: ({ drive }) => ({
            indexes: [0],
            targetOwnerId: drive.ownerId,
            targetMountId: drive.mountId,
            targetParentId: drive.rootId,
        }),
    },
    'GET /mail/:ownerId/message/:id/attachment/:index/:fileName': { index: 0 },
    'GET /mail/:ownerId/message/:id/attachment/:index/embed/:fileName': { index: 0 },
    'GET /mail/:ownerId/message/:id/attachment/:index/preview/text': { index: 0 },
    'GET /mail/:ownerId/message/:id/attachment/:index/preview/vcard': { index: 1 },
    'GET /mail/:ownerId/message/:id/attachment/:index/preview/eml': { index: 2 },
    'GET /mail/:ownerId/message/:id/attachment/:index/preview/ics': { index: 3 },
    'POST /mail/:ownerId/import': { body: () => makeEml('Imported') },
    'POST /mail/:ownerId/import-from-drive': { json: fromDrive },
    'GET /search/:ownerId': { query: '?q=notes&sources=mail' },
};

// What each route answered: 200, or the status and the reason, which tells this check from one further in.
async function walk(user: TestUser, ownerId: string, box: Mailbox): Promise<Record<string, string>> {
    const answers: Record<string, string> = {};
    for (const [route, probe] of Object.entries(PROBES)) {
        const [method, path] = route.split(' ');
        const url = path
            .replace(':ownerId', ownerId)
            .replace(':mailboxPath', 'inbox')
            .replace(':id', box.messageId)
            .replace(':index', `${probe.index}`)
            .replace(':fileName', 'part');
        const json = probe.json?.(box);
        const res = await authedRequest(user.sessionToken, url + (probe.query ?? ''), {
            method,
            ...(json && { headers: { 'Content-Type': 'application/json' } }),
            body: json ? JSON.stringify(json) : probe.body?.(),
        });
        // A zip streams while it holds the Home, so an answer nobody reads would keep it into the next test.
        if (res.ok) await res.body?.cancel();
        answers[route] = res.ok ? '200' : `${res.status} ${await res.text()}`;
    }
    return answers;
}

const everyRoute = (answer: string) => Object.fromEntries(Object.keys(PROBES).map((route) => [route, answer]));

let ctx: TestContext;
let orgId: string;
// Alice owns the server and makes every team, and is in none of them.
let member: TestUser;
let teamId: string;
let address: string;
let teamBox: Mailbox;
let sent: mailer.OutboundMail[];

async function setAddress(team: string, to: string, mailbox: boolean): Promise<void> {
    const body: TeamAddress = { address: to, mailbox, internalOnly: false };
    expect((await call(ctx.alice.user, 'PUT', `/team/${teamOwnerId(team)}/address`, body)).status).toBe(200);
}

async function makeTeam(to: string, mailbox: boolean, members: TestUser[]): Promise<string> {
    const id = await createTeam(ctx, orgId, `Support ${crypto.randomUUID().slice(0, 8)}`);
    for (const user of members) await addMember(ctx, id, user.id);
    await setAddress(id, to, mailbox);
    return id;
}

async function driveOf(user: TestUser): Promise<Mailbox['drive']> {
    const mountId = await firstMountId(user.sessionToken, user.id);
    const root = await driveGet(user.sessionToken, user.id, mountId, 'root');
    return { ownerId: user.id, mountId, rootId: root.id };
}

function upload(user: TestUser, drive: Mailbox['drive'], name: string, text: string): Promise<DrivePath> {
    return driveUpload(user.sessionToken, drive.ownerId, drive.mountId, drive.rootId, new File([text], name));
}

// A mailbox of `to` with its mail, which `user` walks with a drive of their own.
async function fillMailbox(user: TestUser, to: string): Promise<Mailbox> {
    const drive = await driveOf(user);
    return {
        messageId: await deliver(to, messageWithParts(to, 'With parts')),
        spareId: await deliver(to, makeEml('Spare')),
        drive,
        emlId: (await upload(user, drive, 'saved.eml', makeEml('Saved'))).id,
    };
}

async function rowsOf(user: TestUser, ownerId: string, mailbox: string): Promise<EmailSummary[]> {
    return mailboxRows(await authedRequest(user.sessionToken, `/mail/${ownerId}/mailbox/${mailbox}`));
}

beforeAll(async () => {
    ctx = await getTestContext();
    orgId = getServerConfig()?.orgId ?? '';
    await call(ctx.alice.user, 'POST', '/auth/organization/set-active', { organizationId: orgId });
    member = await freshUser('Member');
    address = fresh('support');
    teamId = await makeTeam(address, true, [member]);
    teamBox = await fillMailbox(member, address);
});

let send: ReturnType<typeof spyOn> | undefined;
function captureSends(): void {
    sent = [];
    send = spyOn(mailer, 'trySendMail').mockImplementation(async (message) => {
        sent.push(message);
        return { sent: true, refused: [] };
    });
}
afterEach(() => {
    send?.mockRestore();
    send = undefined;
});

test('every route that opens a mail account has a probe', () => {
    const routes = [...mailRouter.routes, ...searchRouter.routes]
        .map(({ method, path }) => `${method} ${path}`)
        .filter((route) => /^\w+ \/(?:mail|search)\//.test(route) && route !== 'POST /mail/deliver/:to');
    expect(Object.keys(PROBES).toSorted()).toEqual(routes.toSorted());
});

describe('Every mail route and the mail search, on a team mailbox', () => {
    test('let a member through', async () => {
        captureSends();
        expect(await walk(member, teamOwnerId(teamId), teamBox)).toEqual(everyRoute('200'));
    });

    test('refuse someone outside the team, an org admin too', async () => {
        for (const outsider of [await freshUser('Outsider'), ctx.alice.user]) {
            const answers = await walk(outsider, teamOwnerId(teamId), teamBox);
            expect(answers).toEqual(everyRoute(`403 ${NOT_A_MEMBER}`));
        }
    });

    test("refuse someone outside the team before they open the team's Home", async () => {
        const outsider = await freshUser('Stranger');
        await evictHome(teamOwnerId(teamId));
        expect(await walk(outsider, teamOwnerId(teamId), teamBox)).toEqual(everyRoute(`403 ${NOT_A_MEMBER}`));
        expect(atHome(teamOwnerId(teamId))).toBe(false);
    });

    test('refuse a guest', async () => {
        const guest = await createTestGuest('Team Guest');
        expect(await walk(guest, teamOwnerId(teamId), teamBox)).toEqual({
            ...everyRoute(`403 ${NOT_A_MEMBER}`),
            'GET /search/:ownerId': '403 Guests cannot access this resource',
        });
    });

    test('refuse a member from the moment they are removed', async () => {
        const leaver = await freshUser('Leaver');
        await addMember(ctx, teamId, leaver.id);
        const mailboxes = `/mail/${teamOwnerId(teamId)}/mailboxes`;
        expect((await authedRequest(leaver.sessionToken, mailboxes)).status).toBe(200);

        const removal = { teamId, userId: leaver.id };
        const removed = await call(ctx.alice.user, 'POST', '/auth/organization/remove-team-member', removal);

        expect(removed.status).toBe(200);
        expect(await walk(leaver, teamOwnerId(teamId), teamBox)).toEqual(everyRoute(`403 ${NOT_A_MEMBER}`));
    });

    test('refuse a member of a team on copies, or whose mailbox was turned off', async () => {
        const copies = await makeTeam(fresh('copies'), false, [member]);
        expect(await walk(member, teamOwnerId(copies), teamBox)).toEqual(everyRoute(`403 ${NO_MAILBOX}`));

        const was = fresh('was');
        const off = await makeTeam(was, true, [member]);
        await deliver(was, makeEml('Kept'));
        await setAddress(off, was, false);
        expect(await walk(member, teamOwnerId(off), teamBox)).toEqual(everyRoute(`403 ${NO_MAILBOX}`));
    });
});

describe('Every mail route and the mail search, on a mailbox of a person', () => {
    test('let that person through', async () => {
        captureSends();
        const box = await fillMailbox(member, member.email);
        expect(await walk(member, member.id, box)).toEqual(everyRoute('200'));
    });

    test('refuse everyone else, a teammate and an org admin too', async () => {
        const teammate = await freshUser('Teammate');
        await addMember(ctx, teamId, teammate.id);
        for (const other of [teammate, ctx.alice.user]) {
            expect(await walk(other, member.id, teamBox)).toEqual(everyRoute(`403 ${NOT_YOURS}`));
        }
    });

    test("refuse a guest's own id, which has no mailbox", async () => {
        const guest = await createTestGuest('Own Guest');
        expect(await walk(guest, guest.id, teamBox)).toEqual({
            ...everyRoute(`403 ${NO_MAILBOX}`),
            'GET /search/:ownerId': '403 Guests cannot access this resource',
        });
    });
});

describe('A member in the team mailbox', () => {
    test("sends as the team, into the team's Sent, and shares the linked file as themselves", async () => {
        captureSends();
        const drive = await driveOf(member);
        const file = await upload(member, drive, 'offer.txt', 'Our offer');
        const reference: AttachmentReference = {
            type: 'reference',
            ownerId: member.id,
            mountId: drive.mountId,
            id: file.id,
            name: file.name,
            driveType: file.type,
            mimeType: file.mimeType,
        };
        const subject = `Offer ${crypto.randomUUID()}`;
        const mail = { subject, text: 'Hello.', to: CUSTOMER, driveReferences: [reference] };

        const res = await call(member, 'POST', `/mail/${teamOwnerId(teamId)}/message/send`, {
            mail,
            grantAccessRefIds: [file.id],
        });

        expect(res.status).toBe(200);
        expect(sent.map(({ from }) => from?.address)).toEqual([address]);
        const row = findOrFail(await rowsOf(member, teamOwnerId(teamId), MAILBOX_SENT), (m) => m.subject === subject);
        expect(row.fromShort).toStartWith('Support ');
        expect((await rowsOf(member, member.id, MAILBOX_SENT)).map((m) => m.subject)).not.toContain(subject);
        const shared = await driveGet(member.sessionToken, member.id, drive.mountId, `path/${file.id}`);
        expect(shared.acl).toMatchObject([{ id: 'customer@external.com', read: true, write: false }]);
    });

    test("can't attach a file they have no access to, and can attach it once it is shared with them", async () => {
        const drive = await driveOf(ctx.bob.user);
        const file = await upload(ctx.bob.user, drive, 'private.txt', 'Not for the team');
        const attach = () =>
            call(member, 'POST', `/mail/${teamOwnerId(teamId)}/message/draft/attachment-from-drive`, {
                sourceOwnerId: drive.ownerId,
                sourceMountId: drive.mountId,
                sourcePathId: file.id,
            });
        expect((await attach()).status).toBe(403);

        const acl = { add: [{ id: member.id, read: true, write: false }] };
        const aclUrl = `/drive/${drive.ownerId}/${drive.mountId}/path/${file.id}/acl`;
        expect((await call(ctx.bob.user, 'PUT', aclUrl, acl)).status).toBe(200);

        expect((await assertJson<DraftAttachmentUpload>(await attach())).filename).toBe('private.txt');
    });

    test("fills the team's budget with an attachment or an import, and not their own", async () => {
        const full = await makeTeam(fresh('full'), true, [member]);
        const before = getServerSettings().quotas.homeDataMaxMB;
        const stage = (ownerId: string, size: number) => {
            const form = new FormData();
            form.append('file', new File(['f'.repeat(size)], 'fill.txt', { type: 'text/plain' }));
            return authedRequest(member.sessionToken, `/mail/${ownerId}/message/draft/attachment`, {
                method: 'POST',
                body: form,
            });
        };
        const importInto = (ownerId: string) =>
            authedRequest(member.sessionToken, `/mail/${ownerId}/import`, { method: 'POST', body: makeEml('More') });
        const drive = await driveOf(member);
        const file = await upload(member, drive, 'more.txt', 'More');
        const attachTo = (ownerId: string) =>
            call(member, 'POST', `/mail/${ownerId}/message/draft/attachment-from-drive`, {
                sourceOwnerId: drive.ownerId,
                sourceMountId: drive.mountId,
                sourcePathId: file.id,
            });
        await updateServerSettings({ quotas: { homeDataMaxMB: 2 } });
        try {
            const used = await (await getTeamHome(teamOwnerId(full))).dataSize();
            expect((await stage(teamOwnerId(full), 2 * MB - used)).status).toBe(200);
            expect((await stage(teamOwnerId(full), 1)).status).toBe(507);
            expect((await importInto(teamOwnerId(full))).status).toBe(507);
            expect((await attachTo(teamOwnerId(full))).status).toBe(507);
            expect((await stage(member.id, 1)).status).toBe(200);
            expect((await attachTo(member.id)).status).toBe(200);
            expect((await importInto(member.id)).status).toBe(200);
        } finally {
            await updateServerSettings({ quotas: { homeDataMaxMB: before } });
        }
    });

    test('reads a message with its embedded image in the body', async () => {
        const png = Buffer.from(TEST_PNG_BYTES).toString('base64');
        const id = await deliver(
            address,
            [
                'From: sender@external.com',
                `To: ${address}`,
                'Subject: Embedded',
                'MIME-Version: 1.0',
                'Content-Type: multipart/related; boundary="rel"',
                '',
                '--rel',
                'Content-Type: text/html; charset=utf-8',
                '',
                '<p>Look</p><img src="cid:logo@external">',
                '--rel',
                'Content-Type: image/png; name="logo.png"',
                'Content-ID: <logo@external>',
                'Content-Disposition: inline; filename="logo.png"',
                'Content-Transfer-Encoding: base64',
                '',
                png,
                '--rel--',
            ].join('\r\n'),
        );
        const url = `/mail/${teamOwnerId(teamId)}/message/${id}`;
        const message = await assertJson<Email>(await authedRequest(member.sessionToken, url));
        expect(message.html).toContain(`src="data:image/png;base64,${png}"`);
        expect(message.html).not.toContain(member.id);
    });

    test("another member sees the same mailbox: what is read, and the team's drafts", async () => {
        const colleague = await freshUser('Colleague');
        await addMember(ctx, teamId, colleague.id);
        const id = await deliver(address, makeEml('For either of us'));
        await call(member, 'PUT', `/mail/${teamOwnerId(teamId)}/message/flags`, { ids: [id], read: true });
        const draft = await putDraft(member.sessionToken, teamOwnerId(teamId), { subject: 'Half an answer' });

        const inbox = await rowsOf(colleague, teamOwnerId(teamId), MAILBOX_INBOX);
        expect(findOrFail(inbox, (m) => m.id === id).isRead).toBe(true);
        const drafts = await rowsOf(colleague, teamOwnerId(teamId), 'Drafts');
        expect(drafts.map((m) => m.id)).toContain(draft.id);
    });
});

describe('Search on a team', () => {
    test("finds the team's mail for a member, who does not find it in their own", async () => {
        const word = `zebra${crypto.randomUUID().slice(0, 8)}`;
        await deliver(address, makeEml(`About ${word}`));
        const search = async (ownerId: string) =>
            assertJson<SearchResponse>(
                await authedRequest(member.sessionToken, `/search/${ownerId}?q=${word}&sources=mail`),
            );
        const found = await search(teamOwnerId(teamId));
        expect(found.mail.map((m) => m.subject)).toEqual([`About ${word}`]);
        expect(found.file).toEqual([]);
        expect((await search(member.id)).mail).toEqual([]);
    });

    test('refuses a member anything but the mail source alone', async () => {
        for (const sources of ['', '&sources=file', '&sources=mail,file', '&sources=', '&sources=drive']) {
            const url = `/search/${teamOwnerId(teamId)}?q=notes${sources}`;
            const res = await authedRequest(member.sessionToken, url);
            expect([sources, res.status]).toEqual([sources, 403]);
        }
    });
});

test("my teams name a team mailbox's address, and none for a team on copies or without an address", async () => {
    const copies = await makeTeam(fresh('copies'), false, [member]);
    const none = await createTeam(ctx, orgId, `None ${crypto.randomUUID().slice(0, 8)}`);
    await addMember(ctx, none, member.id);

    const teams = await assertJson<MyTeam[]>(await call(member, 'GET', `/home/${member.id}/my-teams`));

    const addressOf = (id: string) => findOrFail(teams, (team) => team.id === id).mailAddress;
    expect([teamId, copies, none].map(addressOf)).toEqual([address, null, null]);
});

test("my teams list a team mailbox's aliases, and none for a team on copies", async () => {
    const [press, contact] = [fresh('press'), fresh('contact')];
    const desk = await makeTeam(fresh('desk'), true, [member]);
    const copies = await makeTeam(fresh('copies'), false, [member]);
    for (const [team, extra] of [
        [desk, press],
        [copies, contact],
    ] as const) {
        const added = await call(ctx.alice.user, 'PUT', `/team/${teamOwnerId(team)}/address`, { add: extra });
        expect(added.status).toBe(200);
    }

    const teams = await assertJson<MyTeam[]>(await call(member, 'GET', `/home/${member.id}/my-teams`));

    const aliasesOf = (id: string) => findOrFail(teams, (team) => team.id === id).mailAliases;
    expect([desk, copies, teamId].map(aliasesOf)).toEqual([[press], [], []]);
});

// An account beside an alias, as a race or a restore can leave, gets the alias's mail, so the team can't write from it.
test("my teams leave out an alias an account holds, as the alias's mail goes to the account", async () => {
    const taken = fresh('taken');
    const desk = await makeTeam(fresh('desk'), true, [member]);
    await createTestUser(taken, PASSWORD, 'Taken');
    getAuthDrizzleDb().insert(mailAddress).values({ address: taken, teamId: desk, alias: true }).run();

    const teams = await assertJson<MyTeam[]>(await call(member, 'GET', `/home/${member.id}/my-teams`));

    expect(findOrFail(teams, (team) => team.id === desk).mailAliases).toEqual([]);
});

test("my teams name a team mailbox's address while a restore keeps the team's Home shut", async () => {
    const ownerId = teamOwnerId(teamId);
    const errors = spyOn(console, 'error').mockImplementation(() => {});
    await evictHome(ownerId);
    markHomeRestoring(ownerId);
    try {
        const teams = await assertJson<MyTeam[]>(await call(member, 'GET', `/home/${member.id}/my-teams`));
        const team = findOrFail(teams, ({ id }) => id === teamId);
        expect(team).toMatchObject({ mounts: [], mailAddress: address });
    } finally {
        clearHomeRestoring(ownerId);
        errors.mockRestore();
    }
});
