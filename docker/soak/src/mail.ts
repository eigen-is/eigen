// The soak's Mail domain. Every message carries a unique marker in its subject and body; users send to each other
// through Postfix, save drafts, some with an attachment, and save or send them again, move, flag, mark read and delete
// for good, and keep beliefs of each marker's folder and flags. A recipient reads an attachment back by its hash and
// saves it to its Drive; a heavy run appends over IMAP, as a mail client would, and moves while Eigen flags. The final
// check pages every mailbox, checks the pages against the totals, and compares the markers found with the beliefs.

import type { BulkResult } from '@workspace/lib/types/bulk';
import { DEFAULT_MOUNT_ID } from '@workspace/lib/types/mount';
import type { Answer } from './client';
import { must, said } from './client';
import { HEAVY_MAIL_USER } from './heavy';
import type { Imap } from './imap';
import { ImapRefusal, imapLogin } from './imap';
import type { CanaryToken, Domain, OpSpec, Problem, Run, User } from './lib';
import {
    canaryToken,
    isTolerated,
    judge,
    neighbours,
    ownRoot,
    persisted,
    poll,
    record,
    say,
    settleBulk,
    sha256,
} from './lib';
import type { Attachment, Draft, Found, Mailbox } from './mail-beliefs';
import {
    compareMail,
    drafted,
    flagged,
    IMAP_MOVE,
    mailMarkerOf,
    moved,
    newMailbox,
    sent,
    unsureMarks,
} from './mail-beliefs';

const appended = (user: User, marker: string): string =>
    [
        'From: Soak <soak@eigen.test>',
        `To: ${user.email}`,
        `Subject: [soak] ${marker}`,
        `Date: ${new Date().toUTCString()}`,
        `Message-ID: <${marker}@soak.invalid>`,
        '',
        `Soak mail ${marker}, appended over IMAP.`,
        '',
    ].join('\r\n');

const WORK_FOLDERS = ['INBOX', 'Archive', 'Trash'] as const;
const SEED_MAILS = 2;
const APPEND_BATCH = 200;
const APPEND_SESSIONS = 4;
// What each IMAP move appends, so later moves find messages with known UIDs.
const APPEND_SUPPLY = 5;

type WorkFolder = (typeof WORK_FOLDERS)[number];
// `saves` holds each user's `mail-saves` folder, at the root of its own drive, where no Drive op looks.
type MailState = { counter: number; boxes: Mailbox[]; canaries: CanaryToken[]; saves: string[] };

export function makeMail(run: Run): Domain {
    const { state, save } = persisted<MailState>(run, 'mail', () => ({
        counter: 0,
        boxes: run.users.map((user) => newMailbox(user.i)),
        canaries: [],
        saves: [],
    }));
    const canaryMarkers = () => new Set(state.canaries.map((c) => c.token));
    const mail = (user: User) => user.api.mail({ ownerId: user.id });
    const spec = (op: string, n = 1): OpSpec => ({ domain: 'mail', op, from: Date.now(), n });
    const others = (user: User) => run.users.filter((u) => u.i !== user.i);
    const usersOf = (to: readonly number[]) => to.map((i) => run.users[i]);
    const nextMarker = (user: User) => `soak-u${user.i}-${++state.counter}`;
    // The whole message, as the composer sends it with each save: a field left out is cleared.
    const message = (user: User, marker: string, to: readonly User[]) => {
        const addresses = to.map((u) => u.email);
        return {
            subject: `[soak] ${marker}`,
            to: { value: addresses.map((address) => ({ address, name: '' })), text: addresses.join(', ') },
            text: `Soak mail ${marker} from u${user.i}.`,
            html: `<p>Soak mail ${marker} from u${user.i}.</p>`,
        };
    };

    // A send of a draft saves it once more before it goes, so the sender's copy can't be gone.
    async function send(user: User, to: readonly User[], draft?: Draft & { marker: string }): Promise<void> {
        const marker = draft?.marker ?? nextMarker(user);
        const op = spec(draft ? 'send draft' : 'send', to.length);
        const answer = await mail(user).message.send.post({ mail: { ...message(user, marker, to), id: draft?.id } });
        const recipients = to.map((u) => u.i);
        sent(state.boxes, user.i, recipients, marker);
        if ((await judge(run, user, op, answer)) !== 'ok' || answer.data === null) {
            unsureMarks(state.boxes[user.i], [marker], draft === undefined);
            for (const i of recipients) unsureMarks(state.boxes[i], [marker], true);
            return;
        }
        const refused = answer.data.failedRecipients ?? [];
        if (refused.length > 0) {
            const detail = `failed recipients ${refused.join(', ')}`;
            record(run, user, op, { status: answer.status, cls: 'FAIL_OUTCOME', detail });
        }
        for (const u of to) {
            if (refused.includes(u.email)) unsureMarks(state.boxes[u.i], [marker], true);
            else if (draft?.attachment) state.boxes[u.i].attachments[marker] = draft.attachment;
        }
    }

    async function saveDraft(user: User): Promise<void> {
        const box = state.boxes[user.i];
        const marker = nextMarker(user);
        const to = [user.tools.pick(others(user))];
        const tempAttachmentIds: string[] = [];
        let attachment: Attachment | undefined;
        if (user.tools.rand() < 0.5) {
            const bytes = user.tools.bytes(user.tools.int(100, 32_000));
            const file = new File([bytes], `${marker}.bin`);
            const op = spec('draft attachment');
            const staged = await mail(user).message.draft.attachment.post({ file });
            if ((await judge(run, user, op, staged)) !== 'ok' || staged.data === null) return;
            tempAttachmentIds.push(staged.data.tempId);
            attachment = { name: file.name, sha: sha256(bytes) };
        }
        const op = spec('draft');
        const answer = await mail(user).message.draft.put({ mail: message(user, marker, to), tempAttachmentIds });
        drafted(box, marker);
        if ((await judge(run, user, op, answer)) !== 'ok' || answer.data === null) {
            unsureMarks(box, [marker], true);
            return;
        }
        box.drafts[marker] = { id: answer.data.id, to: to.map((u) => u.i), attachment };
    }

    // A save under the draft's id replaces it and keeps its attachment. A crash may leave its old file beside the new
    // one, but the index holds one row per id and a sync keeps the newer file, so even an unclear save leaves one draft.
    async function resaveDraft(user: User): Promise<void> {
        const box = state.boxes[user.i];
        const markers = Object.keys(box.drafts);
        if (markers.length === 0) return saveDraft(user);
        const marker = user.tools.pick(markers);
        const { id, to } = box.drafts[marker];
        const op = spec('redraft');
        const answer = await mail(user).message.draft.put({ mail: { ...message(user, marker, usersOf(to)), id } });
        await judge(run, user, op, answer);
    }

    // A save after a send is refused with a 409, so a draft is never saved again once its send went out, clear or not.
    async function sendDraft(user: User): Promise<void> {
        const box = state.boxes[user.i];
        const markers = Object.keys(box.drafts);
        if (markers.length === 0) return saveDraft(user);
        const marker = user.tools.pick(markers);
        const draft = box.drafts[marker];
        delete box.drafts[marker];
        await send(user, usersOf(draft.to), { ...draft, marker });
    }

    async function readAttachment(user: User): Promise<void> {
        const box = state.boxes[user.i];
        const list = (await listed(user, user.tools.pick(WORK_FOLDERS))).filter((m) => box.attachments[m.marker]);
        if (list.length === 0) return saveDraft(user);
        const { id, marker } = user.tools.pick(list);
        const { name, sha } = box.attachments[marker];
        const op = spec('attachment');
        const answer = await user.fetch(`/mail/${user.id}/message/${id}/attachment/0/${encodeURIComponent(name)}`);
        if ((await judge(run, user, op, answer)) !== 'ok') return;
        await sameBytes(user, op, answer, sha, `${marker}'s attachment`);
        const toDrive = spec('save to drive');
        const saved = await mail(user)
            .message({ id })
            .attachments['save-to-drive'].post({
                indexes: [0],
                targetOwnerId: user.id,
                targetMountId: DEFAULT_MOUNT_ID,
                targetParentId: state.saves[user.i],
            });
        if ((await judge(run, user, toDrive, saved)) !== 'ok' || saved.data === null) return;
        const back = spec('read saved');
        const copy = await user.fetch(`/drive/${user.id}/${DEFAULT_MOUNT_ID}/file/${saved.data[0].id}/download`);
        if ((await judge(run, user, back, copy)) === 'ok')
            await sameBytes(user, back, copy, sha, `${marker}'s saved copy`);
    }

    async function sameBytes(user: User, op: OpSpec, answer: Response, sha: string, what: string): Promise<void> {
        const got = sha256(await answer.arrayBuffer());
        if (got !== sha) {
            const detail = `${what}: sha ${got.slice(0, 12)}, sent ${sha.slice(0, 12)}`;
            record(run, user, op, { status: answer.status, cls: 'FAIL_OUTCOME', detail });
        }
    }

    // The user's own messages in one folder as the list shows them, whose markers it believes there for sure.
    async function listed(user: User, folder: WorkFolder) {
        const op = spec('list');
        const answer = await mail(user)
            .mailbox({ mailboxPath: folder })
            .get({ query: { limit: 100 } });
        if ((await judge(run, user, op, answer)) !== 'ok' || answer.data === null) return [];
        const box = state.boxes[user.i];
        const canaries = canaryMarkers();
        return answer.data.emails.flatMap((email) => {
            const marker = mailMarkerOf(email.subject);
            const mark = marker === undefined ? undefined : box.marks[marker];
            if (marker === undefined || !mark || mark.uncertain || mark.folder !== folder || canaries.has(marker))
                return [];
            return [{ id: email.id, marker }];
        });
    }

    // Some of the user's messages in one folder through one bulk call; the beliefs change for those it took. Nobody
    // else touches the mailbox, so any refusal is a FAIL.
    async function bulk(
        user: User,
        name: string,
        folder: WorkFolder,
        call: (ids: string[]) => Promise<Answer<BulkResult>>,
        apply: (box: Mailbox, markers: readonly string[]) => void,
        mayBeGone = false,
    ): Promise<void> {
        const list = await listed(user, folder);
        const chosen = user.tools.sample(list, user.tools.subsetSize(list.length, run.knobs.maxBulk));
        if (chosen.length === 0) return;
        const box = state.boxes[user.i];
        const markersOf = (ids: readonly string[]) => chosen.filter((c) => ids.includes(c.id)).map((c) => c.marker);
        const ids = chosen.map((c) => c.id);
        const unsure = (some: readonly string[]) => unsureMarks(box, markersOf(some), mayBeGone);
        const refused = await settleBulk(run, user, spec(name, ids.length), await call(ids), ids, unsure, () => true);
        if (refused) apply(box, markersOf(ids.filter((id) => !refused.includes(id))));
    }

    function move(user: User): Promise<void> {
        const from = user.tools.pick(WORK_FOLDERS);
        const to = user.tools.pick(WORK_FOLDERS.filter((f) => f !== from));
        return bulk(
            user,
            'move',
            from,
            (ids) => mail(user).message.move.put({ ids, mailbox: to }),
            (box, markers) => moved(box, markers, to),
        );
    }

    function setFlags(user: User, name: string, flags: { read?: boolean; flagged?: boolean }): Promise<void> {
        return bulk(
            user,
            name,
            user.tools.pick(WORK_FOLDERS),
            (ids) => mail(user).message.flags.put({ ids, ...flags }),
            (box, markers) => flagged(box, markers, flags),
        );
    }

    function deleteForever(user: User): Promise<void> {
        return bulk(
            user,
            'delete for good',
            'Trash',
            (ids) => mail(user).message.delete.post({ ids }),
            (box, markers) => moved(box, markers, 'gone'),
            true,
        );
    }

    // Marked messages into the user's INBOX over IMAP, believed unread there, each with the UID Dovecot answered. A
    // batch whose answer never came may or may not have landed.
    async function appendMarked(imap: Imap, user: User, n: number): Promise<void> {
        const box = state.boxes[user.i];
        for (let done = 0; done < n; done += APPEND_BATCH) {
            const markers = Array.from({ length: Math.min(APPEND_BATCH, n - done) }, () => nextMarker(user));
            for (const marker of markers) sent(state.boxes, null, [user.i], marker);
            try {
                const uids = await Promise.all(markers.map((marker) => imap.append('INBOX', appended(user, marker))));
                for (const [k, uid] of uids.entries()) if (uid !== undefined) box.uids[markers[k]] = uid;
            } catch (error) {
                unsureMarks(box, markers, true);
                throw error;
            }
        }
    }

    // Moves some INBOX messages to Archive over IMAP while Eigen flags about half of them, the race that can leave
    // a message in two folders or make Dovecot refuse the move, then appends a few more.
    async function imapMove(user: User): Promise<void> {
        const box = state.boxes[user.i];
        const op = spec('imap-move');
        const list = (await listed(user, IMAP_MOVE.from)).filter((m) => box.uids[m.marker] !== undefined);
        const chosen = user.tools.sample(list, user.tools.subsetSize(list.length, run.knobs.maxBulk));
        const raced = chosen.filter(() => user.tools.rand() < 0.5);
        const calm = chosen.filter((c) => !raced.includes(c)).map((c) => c.marker);
        const ids = raced.map((c) => c.id);
        // A move over IMAP racing a flag change in Eigen may leave the message in either folder, or in both.
        const racedMarkers = raced.map((c) => c.marker);
        unsureMarks(box, racedMarkers);
        for (const marker of racedMarkers) box.marks[marker].raced = true;
        let imap: Imap | undefined;
        try {
            imap = await imapLogin(run.stack.imapsPort, user.email, user.password);
            if (chosen.length > 0) {
                await imap.select(IMAP_MOVE.from);
                const uids = chosen.map((c) => box.uids[c.marker]);
                const flagOp = spec('imap-move flag', ids.length);
                const [took, flags] = await Promise.all([
                    imap.uidMove(uids, IMAP_MOVE.to).catch((error: unknown) => {
                        if (ids.length > 0 && error instanceof ImapRefusal && error.code === 'EXPUNGEISSUED')
                            return error;
                        throw error;
                    }),
                    ids.length > 0 ? mail(user).message.flags.put({ ids, flagged: true }) : undefined,
                ]);
                // The raced messages are uncertain already, so a refusal the race causes is no finding.
                if (flags) await judge(run, user, flagOp, flags);
                if (took instanceof ImapRefusal) {
                    unsureMarks(box, calm);
                    record(run, user, op, { status: 0, cls: 'DOVECOT_RACE', detail: took.message });
                    return;
                }
                const moves = calm.filter((marker) => took.includes(box.uids[marker]));
                moved(box, moves, IMAP_MOVE.to);
                for (const c of chosen) delete box.uids[c.marker];
            }
            await appendMarked(imap, user, APPEND_SUPPLY);
        } catch (error) {
            unsureMarks(box, calm);
            if (error instanceof ImapRefusal)
                record(run, user, op, { status: 0, cls: 'FAIL_STATUS', detail: error.message });
            else await judge(run, user, op, { status: 0, error });
            return;
        } finally {
            await imap?.close();
        }
        await judge(run, user, op, { status: 200, error: null });
    }

    // The heavy mail user's INBOX, filled over a few IMAP sessions at once.
    async function seedHeavy(): Promise<void> {
        const user = run.users[HEAVY_MAIL_USER];
        const from = Date.now();
        const n = run.knobs.heavyMails;
        const per = Math.ceil(n / APPEND_SESSIONS);
        await Promise.all(
            Array.from({ length: APPEND_SESSIONS }, async (_, s) => {
                const imap = await imapLogin(run.stack.imapsPort, user.email, user.password);
                try {
                    await appendMarked(imap, user, Math.max(0, Math.min(per, n - s * per)));
                } finally {
                    await imap.close();
                }
            }),
        );
        record(run, user, { domain: 'heavy', op: 'seed mail', from, n }, { status: 200, cls: 'ok' });
        say(`heavy mail seeded: ${n} messages to u${user.i} over IMAP in ${Math.round((Date.now() - from) / 1000)} s`);
    }

    // Every message of every mailbox, page by page, with what doesn't add up between the pages and the counts.
    async function readAll(
        user: User,
    ): Promise<{ found: Found[]; inbox: { id: string; marker: string }[]; problems: Problem[] }> {
        const problems: Problem[] = [];
        const problem = (detail: string) => problems.push({ what: 'mail pages', detail: `u${user.i} ${detail}` });
        const boxes = await mail(user).mailboxes.get();
        if (boxes.data === null) {
            problem(`mailboxes → ${boxes.status} ${await said(boxes)}`);
            return { found: [], inbox: [], problems };
        }
        const found: Found[] = [];
        const inbox: { id: string; marker: string }[] = [];
        for (const box of boxes.data) {
            const emails = [];
            let cursor: { beforeReceivedAt: number; beforeId: string } | null = null;
            do {
                const query: { limit: number; beforeReceivedAt?: number; beforeId?: string } = {
                    limit: 500,
                    ...cursor,
                };
                const page = await mail(user).mailbox({ mailboxPath: box.path }).get({ query });
                if (page.data === null) {
                    problem(`${box.path} page → ${page.status} ${await said(page)}`);
                    break;
                }
                emails.push(...page.data.emails);
                cursor = page.data.nextCursor;
            } while (cursor);
            if (emails.length !== box.total) problem(`${box.path}: ${emails.length} paged, total says ${box.total}`);
            if (new Set(emails.map((e) => e.id)).size !== emails.length)
                problem(`${box.path}: an id twice in the pages`);
            const unread = emails.filter((e) => !e.isRead).length;
            if (unread !== box.unread) problem(`${box.path}: ${unread} unread paged, count says ${box.unread}`);
            for (const email of emails) {
                const marker = mailMarkerOf(email.subject);
                if (marker === undefined) continue;
                found.push({ marker, folder: box.path, read: email.isRead, flagged: email.isFlagged });
                if (box.path === 'INBOX') inbox.push({ id: email.id, marker });
            }
        }
        return { found, inbox, problems };
    }

    // Delivery goes through Postfix, so a check waits up to MAIL_SETTLE_S for the markers to match.
    async function settled(user: User) {
        const compared = async () => {
            const read = await readAll(user);
            return { ...read, all: [...read.problems, ...compareMail(state.boxes[user.i], read.found)] };
        };
        return poll(Date.now() + run.knobs.mailSettleS * 1000, 5000, compared, ({ all }) => all.every(isTolerated));
    }

    async function seed(): Promise<void> {
        for (const user of run.users) {
            for (const j of neighbours(user.i, run.users.length)) {
                for (let k = 0; k < SEED_MAILS; k++) await send(user, [run.users[j]]);
            }
            const home = await ownRoot(user);
            const root = user.api.drive({ ownerId: user.id })({ mountId: DEFAULT_MOUNT_ID }).folder({ pathId: home });
            state.saves[user.i] = (await must(`u${user.i}'s mail-saves`, root.post({ folderName: 'mail-saves' }))).id;
        }
        for (const user of run.users) {
            const token = canaryToken(user);
            const canaryMail = {
                subject: `[canary] ${token}`,
                to: { value: [{ address: user.email, name: '' }], text: user.email },
                text: `The soak's canary ${token} for u${user.i}. No one but its owner may read it.`,
            };
            await must(
                `canary mail to u${user.i}`,
                run.admin.api.mail({ ownerId: run.admin.id }).message.send.post({ mail: canaryMail }),
            );
            sent(state.boxes, null, [user.i], token);
            state.canaries.push({ token, owner: user.i, searchable: true, team: false, paths: [] });
        }
        for (const user of run.users) {
            const { inbox, all } = await settled(user);
            if (!all.every(isTolerated))
                throw new Error(`u${user.i}'s seed mail did not settle: ${JSON.stringify(all.slice(0, 3))}`);
            const canary = state.canaries[user.i];
            const found = inbox.find((m) => m.marker === canary.token);
            if (!found) throw new Error(`u${user.i} has no canary mail`);
            canary.paths = [`/mail/${user.id}/message/${found.id}`];
        }
        say(`mail seeded: ${state.counter} sends, ${state.canaries.length} canaries`);
        if (run.knobs.heavy) await seedHeavy();
        save();
    }

    async function final(): Promise<Problem[]> {
        return (await Promise.all(run.users.map(async (user) => (await settled(user)).all))).flat();
    }

    return {
        name: 'mail',
        weight: 25,
        seed,
        ops: [
            {
                name: 'send',
                weight: 30,
                run: (user) => send(user, user.tools.sample(others(user), user.tools.rand() < 0.7 ? 1 : 2)),
            },
            { name: 'draft', weight: 8, run: saveDraft },
            { name: 'redraft', weight: 4, run: resaveDraft },
            { name: 'send draft', weight: 6, run: sendDraft },
            { name: 'attachment', weight: 6, run: readAttachment },
            { name: 'move', weight: 20, run: move },
            { name: 'flag', weight: 15, run: (user) => setFlags(user, 'flag', { flagged: user.tools.rand() < 0.5 }) },
            { name: 'read', weight: 15, run: (user) => setFlags(user, 'read', { read: user.tools.rand() < 0.6 }) },
            { name: 'deleteForever', weight: 10, run: deleteForever },
            { name: 'imap-move', weight: run.knobs.heavy ? 10 : 0, run: imapMove },
        ],
        canaryTokens: () => state.canaries,
        final,
        save,
    };
}
