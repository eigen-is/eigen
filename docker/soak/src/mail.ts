// The soak's Mail domain. Every message carries a unique marker in its subject and body; users send to each other
// through Postfix, move between INBOX, Archive and Trash, flag, mark read and delete for good, and the beliefs keep
// each marker's folder and flags per user. A heavy run also appends marked messages over IMAP, as a mail client
// would, and moves some over IMAP while Eigen flags them. The final check pages every mailbox, checks the pages
// against the totals, and compares the markers found with the beliefs.

import type { BulkResult } from '@workspace/lib/types/bulk';
import { HEAVY_MAIL_USER } from './heavy';
import type { Imap } from './imap';
import { imapLogin } from './imap';
import type { CanaryToken, Domain, OpSpec, Problem, Run, User } from './lib';
import {
    CANARY_TOKEN,
    canaryToken,
    DOVECOT_TWO_FOLDERS,
    isTolerated,
    judge,
    neighbours,
    persisted,
    record,
    said,
    say,
    settleBulk,
    UNCERTAIN,
} from './lib';

type Folder = 'INBOX' | 'Archive' | 'Trash' | 'Sent' | 'gone';
// An uncertain send or delete for good may have left the message nowhere; any other uncertain op leaves it somewhere.
// A raced one was moved over IMAP while Eigen flagged it.
type MailMark = {
    folder: Folder;
    read: boolean;
    flagged: boolean;
    uncertain?: boolean;
    mayBeGone?: boolean;
    raced?: boolean;
};
// `uids` holds the INBOX UID Dovecot gave a message appended over IMAP, until a move over IMAP names it.
export type Mailbox = { user: number; marks: Record<string, MailMark>; uids: Record<string, number> };
export type Found = { marker: string; folder: string; read: boolean; flagged: boolean };

export function newMailbox(user: number): Mailbox {
    return { user, marks: {}, uids: {} };
}

export function mailMarkerOf(subject: string): string | undefined {
    return (subject.match(/\bsoak-u\d+-\d+\b/) ?? subject.match(CANARY_TOKEN))?.[0];
}

// A send from no mailbox the soak keeps, such as the admin's canary, has no Sent copy to believe.
export function sent(boxes: readonly Mailbox[], from: number | null, to: readonly number[], marker: string): void {
    if (from !== null) boxes[from].marks[marker] = { folder: 'Sent', read: true, flagged: false };
    for (const i of to) boxes[i].marks[marker] = { folder: 'INBOX', read: false, flagged: false };
}

// `gone` is a delete for good.
export function moved(box: Mailbox, markers: readonly string[], folder: Folder): void {
    for (const marker of markers) box.marks[marker].folder = folder;
}

export function flagged(box: Mailbox, markers: readonly string[], flags: { read?: boolean; flagged?: boolean }): void {
    for (const marker of markers) Object.assign(box.marks[marker], flags);
}

export function unsureMarks(box: Mailbox, markers: readonly string[], mayBeGone = false): void {
    for (const marker of markers) {
        box.marks[marker].uncertain = true;
        if (mayBeGone) box.marks[marker].mayBeGone = true;
    }
}

// A move over IMAP racing a flag change in Eigen may leave the message in either folder, or in both.
export function racedMarks(box: Mailbox, markers: readonly string[]): void {
    unsureMarks(box, markers);
    for (const marker of markers) box.marks[marker].raced = true;
}

// A heavy mailbox holds a hundred thousand markers, so the found ones are looked up, not searched.
export function compareMail(box: Mailbox, found: readonly Found[]): Problem[] {
    const problems: Problem[] = [];
    const problem = (detail: string) => problems.push({ what: 'mail markers', detail: `u${box.user} ${detail}` });
    const byMarker = Map.groupBy(found, (f) => f.marker);
    for (const [marker, mark] of Object.entries(box.marks)) {
        const here = byMarker.get(marker) ?? [];
        if (here.length > 1) {
            const detail = `u${box.user} ${marker} in two folders: ${here.map((f) => f.folder).join(', ')}`;
            problems.push({ what: mark.raced ? DOVECOT_TWO_FOLDERS : 'mail markers', detail });
        }
        if (mark.uncertain) {
            problems.push({ what: UNCERTAIN, detail: `u${box.user} mail ${marker}` });
            if (here.length === 0 && !mark.mayBeGone) problem(`${marker} uncertain but not gone for good, missing`);
            continue;
        }
        if (here.length > 1) continue;
        const [at] = here;
        if (mark.folder === 'gone') {
            if (at) problem(`${marker} believed deleted for good, in ${at.folder}`);
        } else if (!at) problem(`${marker} believed in ${mark.folder}, missing`);
        else if (at.folder !== mark.folder) problem(`${marker} in ${at.folder}, believed in ${mark.folder}`);
        else if (mark.folder !== 'Sent' && (at.read !== mark.read || at.flagged !== mark.flagged)) {
            problem(
                `${marker} in ${at.folder} read ${at.read} flagged ${at.flagged}, believed read ${mark.read} flagged ${mark.flagged}`,
            );
        }
    }
    for (const f of found) if (!(f.marker in box.marks)) problem(`${f.marker} in ${f.folder}, never believed`);
    return problems;
}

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
type MailState = { counter: number; boxes: Mailbox[]; canaries: CanaryToken[] };

export function makeMail(run: Run): Domain {
    const { state, save } = persisted<MailState>(run, 'mail', () => ({
        counter: 0,
        boxes: run.users.map((user) => newMailbox(user.i)),
        canaries: [],
    }));
    const canaryMarkers = () => new Set(state.canaries.map((c) => c.token));
    const mail = (user: User) => user.api.mail({ ownerId: user.id });
    const spec = (op: string, n = 1): OpSpec => ({ domain: 'mail', op, from: Date.now(), n });

    async function send(user: User, to: readonly User[]): Promise<void> {
        const marker = `soak-u${user.i}-${++state.counter}`;
        const op = spec('send', to.length);
        const addresses = to.map((u) => u.email);
        const answer = await mail(user).message.send.post({
            mail: {
                subject: `[soak] ${marker}`,
                to: { value: addresses.map((address) => ({ address, name: '' })), text: addresses.join(', ') },
                text: `Soak mail ${marker} from u${user.i}.`,
                html: `<p>Soak mail ${marker} from u${user.i}.</p>`,
            },
        });
        const recipients = to.map((u) => u.i);
        sent(state.boxes, user.i, recipients, marker);
        if ((await judge(run, user, op, answer)) !== 'ok' || answer.data === null) {
            for (const i of [user.i, ...recipients]) unsureMarks(state.boxes[i], [marker], true);
            return;
        }
        const refused = answer.data.failedRecipients ?? [];
        if (refused.length > 0) {
            const detail = `failed recipients ${refused.join(', ')}`;
            record(run, user, op, { status: answer.status, cls: 'FAIL_OUTCOME', detail });
            for (const u of to) if (refused.includes(u.email)) unsureMarks(state.boxes[u.i], [marker], true);
        }
    }

    // The user's own messages in one folder as the list shows them, whose markers it believes there for sure.
    async function listed(user: User, folder: WorkFolder) {
        const answer = await mail(user)
            .mailbox({ mailboxPath: folder })
            .get({ query: { limit: 100 } });
        if ((await judge(run, user, spec('list'), answer)) !== 'ok' || answer.data === null) return [];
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
        call: (ids: string[]) => Promise<{ status: number; data: BulkResult | null; error: unknown }>,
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
            const markers = Array.from(
                { length: Math.min(APPEND_BATCH, n - done) },
                () => `soak-u${user.i}-${++state.counter}`,
            );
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
    // a message in two folders, then appends a few more.
    async function imapMove(user: User): Promise<void> {
        const box = state.boxes[user.i];
        const op = spec('imap-move');
        const list = (await listed(user, 'INBOX')).filter((m) => box.uids[m.marker] !== undefined);
        const chosen = user.tools.sample(list, user.tools.subsetSize(list.length, run.knobs.maxBulk));
        const raced = chosen.filter(() => user.tools.rand() < 0.5);
        const calm = chosen.filter((c) => !raced.includes(c)).map((c) => c.marker);
        const ids = raced.map((c) => c.id);
        const racedMarkers = raced.map((c) => c.marker);
        racedMarks(box, racedMarkers);
        try {
            const imap = await imapLogin(run.stack.imapsPort, user.email, user.password);
            if (chosen.length > 0) {
                await imap.select('INBOX');
                const uids = chosen.map((c) => box.uids[c.marker]);
                const [took, flags] = await Promise.all([
                    imap.uidMove(uids, 'Archive'),
                    ids.length > 0 ? mail(user).message.flags.put({ ids, flagged: true }) : undefined,
                ]);
                const moves = calm.filter((marker) => took.includes(box.uids[marker]));
                moved(box, moves, 'Archive');
                for (const c of chosen) delete box.uids[c.marker];
                // The raced messages are uncertain already, so a refusal the race causes is no finding.
                if (flags) await judge(run, user, spec('imap-move flag', ids.length), flags);
            }
            await appendMarked(imap, user, APPEND_SUPPLY);
            await imap.logout();
        } catch (error) {
            unsureMarks(box, calm);
            await judge(run, user, op, { status: 0, error });
            return;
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
                await appendMarked(imap, user, Math.max(0, Math.min(per, n - s * per)));
                await imap.logout();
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
        const deadline = Date.now() + run.knobs.mailSettleS * 1000;
        for (;;) {
            const read = await readAll(user);
            const all = [...read.problems, ...compareMail(state.boxes[user.i], read.found)];
            if (all.every(isTolerated) || Date.now() > deadline) return { ...read, all };
            await Bun.sleep(5000);
        }
    }

    async function seed(): Promise<void> {
        for (const user of run.users) {
            for (const j of neighbours(user.i, run.users.length)) {
                for (let k = 0; k < SEED_MAILS; k++) await send(user, [run.users[j]]);
            }
        }
        for (const user of run.users) {
            const token = canaryToken(user);
            const answer = await run.admin.api.mail({ ownerId: run.admin.id }).message.send.post({
                mail: {
                    subject: `[canary] ${token}`,
                    to: { value: [{ address: user.email, name: '' }], text: user.email },
                    text: `The soak's canary ${token} for u${user.i}. No one but its owner may read it.`,
                },
            });
            if (answer.data === null)
                throw new Error(`canary mail to u${user.i}: ${answer.status} ${await said(answer)}`);
            sent(state.boxes, null, [user.i], token);
            state.canaries.push({ token, owner: user.i, searchable: true, team: false, paths: [] });
        }
        for (const user of run.users) {
            const { inbox, all } = await settled(user);
            if (!all.every(isTolerated))
                throw new Error(`u${user.i}'s seed mail did not settle: ${JSON.stringify(all.slice(0, 3))}`);
            const canary = state.canaries.find((c) => c.owner === user.i);
            const message = inbox.find((m) => m.marker === canary?.token);
            if (!canary || !message) throw new Error(`u${user.i} has no canary mail`);
            canary.paths = [`/mail/${user.id}/message/${message.id}`, `/mail/${user.id}/mailbox/INBOX`];
        }
        say(`mail seeded: ${state.counter} sends, ${state.canaries.length} canaries`);
        if (run.knobs.heavy) await seedHeavy();
        save();
    }

    async function final(): Promise<Problem[]> {
        const problems = (await Promise.all(run.users.map(async (user) => (await settled(user)).all))).flat();
        save();
        return problems;
    }

    const others = (user: User) => run.users.filter((u) => u.i !== user.i);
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
