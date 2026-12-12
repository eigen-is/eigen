// The access log of a grant, such as a drive share, a chat room's member or a calendar share: each change logged as it
// is sent, and the level an op through the grant may count on for its span, or a race. The domains log their changes
// here and pass that level to judge; the drive ACL's grants, which Drive, Documents and Chat change, sit here too.

import type { CalendarShare } from '@workspace/lib/types/calendar';
import type { DriveACL, DriveACLDelta } from '@workspace/lib/types/drive-access';
import type { Answer, Client } from './client';
import { must } from './client';
import type { OpClass, OpSpec, PathAt, Run, Span, User, Window } from './harness';
import { judge, overlap } from './harness';

// What a grant gives: a drive ACL entry's read and write or read only, a chat room's member or a calendar share's
// level. What an op through a grant may count on is one of them, none, or a race.
export type ShareLevel = 'rw' | 'r';
export type CalendarLevel = CalendarShare['permission'];
export type Level = ShareLevel | 'member' | CalendarLevel;
export type Expected<L extends Level> = L | 'none' | 'race';

// One change to a grant, such as a share, a revoke or a room's member, sent at `from` and answered at `to`, which is
// Infinity while it is in flight. An unclear answer logs it as 'unknown', since the server may have made it or not.
export type AccessChange<L extends Level> = Span & { level: L | 'none' | 'unknown' };

// The level of the change sent last before the span, unless a change overlaps the span or one in flight with it
// disagrees: then a race. An unclear change stays in flight until its chaos window ends.
export function expectedAccess<L extends Level>(
    log: readonly AccessChange<L>[],
    span: Span,
    windows: readonly Window[],
): Expected<L> {
    const changes = log.map((c) =>
        c.level === 'unknown'
            ? { ...c, to: Math.max(c.to, ...windows.filter((w) => overlap(c, w.start, w.end)).map((w) => w.end)) }
            : c,
    );
    if (changes.some((c) => overlap(c, span.from, span.to))) return 'race';
    const before = changes.filter((c) => c.to < span.from);
    if (before.length === 0) return 'none';
    const last = before.reduce((a, b) => (b.from > a.from ? b : a));
    const { level } = last;
    // One owner sends a grant's changes one at a time, so a change that ended as the next was sent ran before it.
    if (level === 'unknown' || before.some((c) => c.to > last.from && c.level !== level)) return 'race';
    return level;
}

// What an op through a grant may count on from its start until now. A write passes the level it needs, and any
// other, such as read only, is none to it.
export function accessFor<L extends Level>(
    log: readonly AccessChange<L>[],
    op: { from: number },
    windows: readonly Window[],
    writes?: L,
): Expected<L> {
    const level = expectedAccess(log, { from: op.from, to: Date.now() }, windows);
    return writes === undefined || level === writes || level === 'race' ? level : 'none';
}

export function startChange<L extends Level>(log: AccessChange<L>[], level: L | 'none'): AccessChange<L> {
    const change = { from: Date.now(), to: Number.POSITIVE_INFINITY, level };
    log.push(change);
    return change;
}

export function endChange<L extends Level>(change: AccessChange<L>, cls: OpClass): void {
    change.to = Date.now();
    if (cls !== 'ok') change.level = 'unknown';
}

// A change the seed or the final step makes outside chaos, which must answer.
export async function mustChange<L extends Level, T>(
    log: AccessChange<L>[],
    level: L | 'none',
    what: string,
    send: () => Promise<Answer<T>>,
): Promise<T> {
    const change = startChange(log, level);
    const data = await must(what, send());
    endChange(change, 'ok');
    return data;
}

// After a change with no clear answer, `read` finds the level the server stored, which every such change takes,
// ended now. True when nothing was unclear or the read answered.
export async function settleChanges<L extends Level>(
    log: AccessChange<L>[],
    read: () => Promise<L | 'none' | null>,
): Promise<boolean> {
    if (log.at(-1)?.level !== 'unknown') return true;
    const level = await read();
    if (level === null) return false;
    for (const change of log.filter((c) => c.level === 'unknown')) {
        change.level = level;
        change.to = Date.now();
    }
    return true;
}

export const pathOf = (client: Client, at: PathAt) =>
    client.api.drive({ ownerId: at.ownerId })({ mountId: at.mountId }).path({ pathId: at.pathId });

// The ACL change that gives the grantee a level; the server replaces an entry it holds for the same id.
export function grantDelta(level: ShareLevel | 'none', ref: string): DriveACLDelta {
    if (level === 'none') return { remove: [ref] };
    return { add: [{ id: ref, read: true, write: level === 'rw' }] };
}

// The level an ACL entry or an effective member gives.
export function entryLevel(entry: { read: boolean; write: boolean } | undefined): ShareLevel | 'none' {
    if (!entry?.read) return 'none';
    return entry.write ? 'rw' : 'r';
}

export function levelIn(acl: readonly DriveACL[] | null, ref: string): ShareLevel | 'none' {
    return entryLevel(acl?.find((e) => e.id === ref));
}

// The owner gives the grantee another level; the change answers 'unknown' as its level when its answer was unclear.
export async function changeGrant(
    run: Run,
    owner: User,
    op: OpSpec,
    at: PathAt,
    grantee: Client,
    log: AccessChange<ShareLevel>[],
    level: ShareLevel | 'none',
): Promise<AccessChange<ShareLevel>> {
    const change = startChange(log, level);
    const answer = await pathOf(owner, at).acl.put(grantDelta(level, grantee.id));
    endChange(change, await judge(run, owner, op, answer));
    return change;
}

// Settles the log by the path's stored ACL.
export function settleGrant<L extends Level>(
    run: Run,
    owner: User,
    op: OpSpec,
    at: PathAt,
    log: AccessChange<L>[],
    levelOf: (acl: readonly DriveACL[] | null) => L | 'none',
): Promise<boolean> {
    return settleChanges(log, async () => {
        const answer = await pathOf(owner, at).get();
        if ((await judge(run, owner, op, answer)) !== 'ok' || answer.data === null) return null;
        return levelOf(answer.data.acl);
    });
}

export async function setGrant(
    owner: Client,
    at: PathAt,
    grantee: Client,
    log: AccessChange<ShareLevel>[],
    level: ShareLevel | 'none',
): Promise<void> {
    const what = `grant ${level} to ${grantee.email} on ${at.pathId}`;
    await mustChange(log, level, what, () => pathOf(owner, at).acl.put(grantDelta(level, grantee.id)));
}
