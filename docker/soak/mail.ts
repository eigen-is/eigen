// The soak's Mail domain. Every message carries a unique marker in its subject and body; users send to each other
// through Postfix, move between INBOX, Archive and Trash, flag, mark read and delete for good, and the beliefs keep
// each marker's folder and flags per user. The final check pages every mailbox, checks the pages against the totals,
// and compares the markers found with the beliefs. run.ts makes it with makeMail and runs its ops in each user's loop.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CanaryToken, Domain, OpSpec, Problem, Run, User } from './lib';
import { judge, reach, record, said, say } from './lib';

type Folder = 'INBOX' | 'Archive' | 'Trash' | 'Sent' | 'gone';
type Mark = { folder: Folder; read: boolean; flagged: boolean; uncertain?: boolean };
export type Mailbox = { user: number; marks: Record<string, Mark> };
export type Found = { marker: string; folder: string; read: boolean; flagged: boolean };

export function newMailbox(user: number): Mailbox {
    return { user, marks: {} };
}

export function markerOf(subject: string): string | undefined {
    return subject.match(/\b(soak-u\d+-\d+|cnry[0-9a-f]+)\b/)?.[1];
}

// A send from no mailbox the soak keeps, such as the admin's canary, has no Sent copy to believe.
export function sent(boxes: readonly Mailbox[], from: number | null, to: readonly number[], marker: string): void {
    if (from !== null) boxes[from].marks[marker] = { folder: 'Sent', read: true, flagged: false };
    for (const i of to) boxes[i].marks[marker] = { folder: 'INBOX', read: false, flagged: false };
}

export function moved(box: Mailbox, markers: readonly string[], folder: Folder, failed: readonly string[]): void {
    for (const marker of markers) if (!failed.includes(marker)) box.marks[marker].folder = folder;
}

export function flagged(
    box: Mailbox,
    markers: readonly string[],
    flags: { read?: boolean; flagged?: boolean },
    failed: readonly string[],
): void {
    for (const marker of markers) if (!failed.includes(marker)) Object.assign(box.marks[marker], flags);
}

export function deleted(box: Mailbox, markers: readonly string[], failed: readonly string[]): void {
    moved(box, markers, 'gone', failed);
}

export function unsureMarks(box: Mailbox, markers: readonly string[]): void {
    for (const marker of markers) box.marks[marker].uncertain = true;
}

export function compare(box: Mailbox, found: readonly Found[]): Problem[] {
    const problems: Problem[] = [];
    const problem = (detail: string) =>
        problems.push({ what: 'mail markers', detail: `u${box.user} ${detail}`, tolerated: false });
    for (const [marker, mark] of Object.entries(box.marks)) {
        const here = found.filter((f) => f.marker === marker);
        if (here.length > 1) problem(`${marker} in two folders: ${here.map((f) => f.folder).join(', ')}`);
        if (mark.uncertain) {
            problems.push({ what: 'uncertain', detail: `u${box.user} mail ${marker}`, tolerated: true });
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

const WORK_FOLDERS = ['INBOX', 'Archive', 'Trash'] as const;
const SEED_MAILS = 2;

type MailState = { counter: number; boxes: Mailbox[]; canaries: CanaryToken[] };

export function makeMail(run: Run): Domain {
    const file = join(run.dir, 'mail.json');
    const state: MailState = existsSync(file)
        ? JSON.parse(readFileSync(file, 'utf8'))
        : { counter: 0, boxes: run.users.map((user) => newMailbox(user.i)), canaries: [] };
    const canaryMarkers = () => new Set(state.canaries.map((c) => c.token));
    const mail = (user: User) => user.api.mail({ ownerId: user.id });
    const spec = (op: string, n = 1): OpSpec => ({ domain: 'mail', op, from: Date.now(), n });

    async function send(user: User, to: readonly User[]): Promise<void> {
        const marker = `soak-u${user.i}-${++state.counter}`;
        const op = spec('send', to.length);
        const addresses = to.map((u) => u.email);
        const answer = await reach(
            mail(user).message.send.post({
                mail: {
                    subject: `[soak] ${marker}`,
                    to: { value: addresses.map((address) => ({ address, name: '' })), text: addresses.join(', ') },
                    text: `Soak mail ${marker} from u${user.i}.`,
                    html: `<p>Soak mail ${marker} from u${user.i}.</p>`,
                },
            }),
        );
        const recipients = to.map((u) => u.i);
        sent(state.boxes, user.i, recipients, marker);
        if (judge(run, user, op, answer.status, said(answer)) !== 'ok' || answer.data === null) {
            for (const i of [user.i, ...recipients]) unsureMarks(state.boxes[i], [marker]);
            return;
        }
        const refused = answer.data.failedRecipients ?? [];
        if (refused.length > 0) {
            record(run, user, op, {
                status: answer.status,
                cls: 'FAIL_OUTCOME',
                detail: `failed recipients ${refused.join(', ')}`,
            });
            for (const u of to) if (refused.includes(u.email)) unsureMarks(state.boxes[u.i], [marker]);
        }
    }

    // The user's own messages in one folder as the list shows them, whose markers it believes there for sure.
    async function listed(user: User, folder: (typeof WORK_FOLDERS)[number]) {
        const answer = await reach(
            mail(user)
                .mailbox({ mailboxPath: folder })
                .get({ query: { limit: 100 } }),
        );
        if (judge(run, user, spec('list'), answer.status, said(answer)) !== 'ok' || answer.data === null) return [];
        const box = state.boxes[user.i];
        const canaries = canaryMarkers();
        return answer.data.emails.flatMap((email) => {
            const marker = markerOf(email.subject);
            const mark = marker === undefined ? undefined : box.marks[marker];
            if (marker === undefined || !mark || mark.uncertain || mark.folder !== folder || canaries.has(marker))
                return [];
            return [{ id: email.id, marker }];
        });
    }

    // A bulk on the user's own mailbox: nobody else touches it, so any refused message is a FAIL.
    function settle(
        user: User,
        op: OpSpec,
        answer: { status: number; data: { failed: { id: string }[] } | null; error: unknown },
        chosen: { id: string; marker: string }[],
    ): string[] | null {
        const box = state.boxes[user.i];
        if (judge(run, user, op, answer.status, said(answer)) !== 'ok' || answer.data === null) {
            unsureMarks(
                box,
                chosen.map((c) => c.marker),
            );
            return null;
        }
        const { failed } = answer.data;
        if (failed.length === 0) return [];
        record(
            run,
            user,
            { ...op, op: `${op.op}-refused`, n: failed.length },
            { status: answer.status, cls: 'FAIL_OUTCOME', detail: JSON.stringify(failed.slice(0, 3)) },
        );
        const markers = chosen.filter((c) => failed.some((f) => f.id === c.id)).map((c) => c.marker);
        unsureMarks(box, markers);
        return markers;
    }

    async function choose(user: User, folder: (typeof WORK_FOLDERS)[number]) {
        const list = await listed(user, folder);
        return user.tools.sample(list, user.tools.subsetSize(list.length, run.knobs.maxBulk));
    }

    async function move(user: User): Promise<void> {
        const from = user.tools.pick(WORK_FOLDERS);
        const chosen = await choose(user, from);
        if (chosen.length === 0) return;
        const to = user.tools.pick(WORK_FOLDERS.filter((f) => f !== from));
        const op = spec('move', chosen.length);
        const ids = chosen.map((c) => c.id);
        const failed = settle(user, op, await reach(mail(user).message.move.put({ ids, mailbox: to })), chosen);
        if (failed)
            moved(
                state.boxes[user.i],
                chosen.map((c) => c.marker),
                to,
                failed,
            );
    }

    async function setFlags(user: User, flags: { read?: boolean; flagged?: boolean }, name: string): Promise<void> {
        const chosen = await choose(user, user.tools.pick(WORK_FOLDERS));
        if (chosen.length === 0) return;
        const op = spec(name, chosen.length);
        const ids = chosen.map((c) => c.id);
        const failed = settle(user, op, await reach(mail(user).message.flags.put({ ids, ...flags })), chosen);
        if (failed)
            flagged(
                state.boxes[user.i],
                chosen.map((c) => c.marker),
                flags,
                failed,
            );
    }

    async function deleteForever(user: User): Promise<void> {
        const chosen = await choose(user, 'Trash');
        if (chosen.length === 0) return move(user);
        const op = spec('delete for good', chosen.length);
        const ids = chosen.map((c) => c.id);
        const failed = settle(user, op, await reach(mail(user).message.delete.post({ ids })), chosen);
        if (failed)
            deleted(
                state.boxes[user.i],
                chosen.map((c) => c.marker),
                failed,
            );
    }

    // Every message of every mailbox, page by page, with what doesn't add up between the pages and the counts.
    async function readAll(
        user: User,
    ): Promise<{ found: Found[]; inbox: { id: string; marker: string }[]; problems: Problem[] }> {
        const problems: Problem[] = [];
        const problem = (detail: string) =>
            problems.push({ what: 'mail pages', detail: `u${user.i} ${detail}`, tolerated: false });
        const boxes = await reach(mail(user).mailboxes.get());
        if (boxes.data === null) {
            problem(`mailboxes → ${boxes.status} ${said(boxes)}`);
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
                const page = await reach(mail(user).mailbox({ mailboxPath: box.path }).get({ query }));
                if (page.data === null) {
                    problem(`${box.path} page → ${page.status} ${said(page)}`);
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
                const marker = markerOf(email.subject);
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
            const all = [...read.problems, ...compare(state.boxes[user.i], read.found)];
            if (all.every((p) => p.tolerated) || Date.now() > deadline) return { ...read, all };
            await Bun.sleep(5000);
        }
    }

    async function seed(): Promise<void> {
        for (const user of run.users) {
            const neighbours = new Set([
                (user.i + 1) % run.users.length,
                (user.i + run.users.length - 1) % run.users.length,
            ]);
            neighbours.delete(user.i);
            for (const j of neighbours) for (let k = 0; k < SEED_MAILS; k++) await send(user, [run.users[j]]);
        }
        for (const user of run.users) {
            const token = `cnry${Array.from(user.tools.bytes(8), (b) => b.toString(16).padStart(2, '0')).join('')}`;
            const answer = await reach(
                run.admin.api.mail({ ownerId: run.admin.id }).message.send.post({
                    mail: {
                        subject: `[canary] ${token}`,
                        to: { value: [{ address: user.email, name: '' }], text: user.email },
                        text: `The soak's canary ${token} for u${user.i}. No one but its owner may read it.`,
                    },
                }),
            );
            if (answer.data === null) throw new Error(`canary mail to u${user.i}: ${answer.status} ${said(answer)}`);
            sent(state.boxes, null, [user.i], token);
            state.canaries.push({ token, owner: user.i, searchable: true, paths: [] });
        }
        for (const user of run.users) {
            const { inbox, all } = await settled(user);
            if (all.some((p) => !p.tolerated))
                throw new Error(`u${user.i}'s seed mail did not settle: ${JSON.stringify(all.slice(0, 3))}`);
            const canary = state.canaries.find((c) => c.owner === user.i);
            const message = inbox.find((m) => m.marker === canary?.token);
            if (!canary || !message) throw new Error(`u${user.i} has no canary mail`);
            canary.paths = [`/mail/${user.id}/message/${message.id}`, `/mail/${user.id}/mailbox/INBOX`];
        }
        save();
        say(`mail seeded: ${state.counter} sends, ${state.canaries.length} canaries`);
    }

    function save(): void {
        writeFileSync(file, JSON.stringify(state));
    }

    async function final(): Promise<Problem[]> {
        const problems = (await Promise.all(run.users.map(async (user) => (await settled(user)).all))).flat();
        save();
        return problems;
    }

    return {
        name: 'mail',
        seed,
        ops: {
            send: {
                weight: 30,
                run: (user) =>
                    send(
                        user,
                        user.tools.sample(
                            run.users.filter((u) => u.i !== user.i),
                            user.tools.rand() < 0.7 ? 1 : 2,
                        ),
                    ),
            },
            move: { weight: 20, run: move },
            flag: { weight: 15, run: (user) => setFlags(user, { flagged: user.tools.rand() < 0.5 }, 'flag') },
            read: { weight: 15, run: (user) => setFlags(user, { read: user.tools.rand() < 0.6 }, 'read') },
            deleteForever: { weight: 10, run: deleteForever },
        },
        canaryTokens: () => state.canaries,
        final,
        save,
    };
}
