// What a soak user believes of its mailbox: each marker's folder and flags, changed by each op as the server changes
// them, such as a send landing in the sender's Sent and each recipient's INBOX, the drafts it may still save or send,
// and the attachments it may read. The Mail domain keeps one mailbox per user and compares it with every message the
// final check pages.

import type { Problem, Window } from './harness';
import { CANARY_TOKEN, DOVECOT_TWO_FOLDERS, killedNear, REDELIVERED, UNCERTAIN } from './harness';

type Folder = 'INBOX' | 'Archive' | 'Trash' | 'Sent' | 'Drafts' | 'gone';
// The heavy run's move over IMAP, so a race with it may leave a message in these two folders and no others.
export const IMAP_MOVE = { from: 'INBOX', to: 'Archive' } as const;
// How long after a send's answer Postfix may still be handing the message to the API.
const DELIVERY_SLACK_MS = 10_000;
// An uncertain send or delete for good may have left the message nowhere; any other uncertain op leaves it somewhere.
// A raced one was moved over IMAP while Eigen flagged it. `sentAt` is when the send that put a recipient's copy in its
// INBOX answered: a kill during Postfix's hand-off after it may have stored the copy without answering Postfix, which
// then delivers it again.
type MailMark = {
    folder: Folder;
    read: boolean;
    flagged: boolean;
    uncertain?: boolean;
    mayBeGone?: boolean;
    raced?: boolean;
    sentAt?: number;
};
export type Attachment = { name: string; sha: string };
// A draft the user may still save again or send, to the users `to`.
export type Draft = { id: string; to: number[]; attachment?: Attachment };
// `uids` holds the INBOX UID Dovecot gave a message appended over IMAP, until a move over IMAP names it; `drafts` and
// `attachments` are keyed by marker.
export type Mailbox = {
    user: number;
    marks: Record<string, MailMark>;
    uids: Record<string, number>;
    drafts: Record<string, Draft>;
    attachments: Record<string, Attachment>;
};
export type Found = { marker: string; folder: string; read: boolean; flagged: boolean };

export function newMailbox(user: number): Mailbox {
    return { user, marks: {}, uids: {}, drafts: {}, attachments: {} };
}

export function mailMarkerOf(subject: string): string | undefined {
    return (subject.match(/\bsoak-u\d+-\d+\b/) ?? subject.match(CANARY_TOKEN))?.[0];
}

// A send from no mailbox the soak keeps, such as the admin's canary, has no Sent copy to believe. A message appended
// over IMAP passes no Postfix, so it has no `sentAt`.
export function sent(
    boxes: readonly Mailbox[],
    from: number | null,
    to: readonly number[],
    marker: string,
    sentAt?: number,
): void {
    if (from !== null) boxes[from].marks[marker] = { folder: 'Sent', read: true, flagged: false };
    for (const i of to) boxes[i].marks[marker] = { folder: 'INBOX', read: false, flagged: false, sentAt };
}

// A save writes a draft read, and a save again under its id replaces it, so it stays one message in Drafts.
export function drafted(box: Mailbox, marker: string): void {
    box.marks[marker] = { folder: 'Drafts', read: true, flagged: false };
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

// A heavy mailbox holds a hundred thousand markers, so the found ones are looked up, not searched.
// A copy delivered twice may sit in any folder beside the first, or outlive it, since the user's ops move either.
export function compareMail(box: Mailbox, found: readonly Found[], windows: readonly Window[]): Problem[] {
    const problems: Problem[] = [];
    const problem = (detail: string, what = 'mail markers') =>
        problems.push({ what, detail: `u${box.user} ${detail}` });
    const byMarker = Map.groupBy(found, (f) => f.marker);
    for (const [marker, mark] of Object.entries(box.marks)) {
        const here = byMarker.get(marker) ?? [];
        const redelivered = mark.sentAt !== undefined && killedNear(mark.sentAt, DELIVERY_SLACK_MS, windows);
        if (here.length > 1) {
            const folders = here.map((f) => f.folder);
            const raceLeft =
                mark.raced &&
                folders.length === 2 &&
                folders.includes(IMAP_MOVE.from) &&
                folders.includes(IMAP_MOVE.to);
            const what = redelivered ? REDELIVERED : raceLeft ? DOVECOT_TWO_FOLDERS : undefined;
            problem(`${marker} in two folders: ${folders.join(', ')}`, what);
        }
        if (mark.uncertain) {
            problem(`mail ${marker}`, UNCERTAIN);
            if (here.length === 0 && !mark.mayBeGone) problem(`${marker} uncertain but not gone for good, missing`);
            continue;
        }
        if (here.length > 1) continue;
        const [at] = here;
        if (mark.folder === 'gone') {
            if (at)
                problem(`${marker} believed deleted for good, in ${at.folder}`, redelivered ? REDELIVERED : undefined);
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
