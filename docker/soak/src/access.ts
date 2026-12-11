// The access log of a grant, such as a drive share, a chat room's member or a calendar share: each change logged as it
// is sent, and the level an op through the grant may count on for its span, or a race. The domains log their changes
// here and pass that level to judge; the drive ACL's grants, which Drive, Documents and Chat change, sit here too.

import type { CalendarShare } from '@workspace/lib/types/calendar';
import type { DriveACL, DriveACLDelta } from '@workspace/lib/types/drive-access';
import type { Client } from './client';
import { must } from './client';
import type { OpClass, OpSpec, Run, Span, User, Window } from './lib';
import { judge, overlap } from './lib';

// What a grant gives: a drive ACL entry's read and write or read only, a chat room's member or a calendar share's
// level. What an op through a grant may count on is one of them, none, or a race.
export type ShareLevel = 'rw' | 'r';
export type CalendarLevel = CalendarShare['permission'];
export type Level = ShareLevel | 'member' | CalendarLevel;
export type Access = Level | 'none' | 'race';

// One change to a grant, such as a share, a revoke or a room's member, sent at `from` and answered at `to`, which is
// Infinity while it is in flight. An unclear answer logs it as 'unknown', since the server may have made it or not.
export type AccessChange<L extends Level> = Span & { level: L | 'none' | 'unknown' };

// The level a grant certainly gives through the span: that of the change sent last before it, when every change in
// flight then agrees and none overlaps the span; else 'race'. An unclear change stays in flight until the chaos
// window it fell in ends, and a grant with no change gives none.
export function expectedAccess<L extends Level>(
    log: readonly AccessChange<L>[],
    span: Span,
    windows: readonly Window[],
): L | 'none' | 'race' {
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
    if (level === 'unknown' || before.some((c) => c.to >= last.from && c.level !== level)) return 'race';
    return level;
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

// One path of an owner's drive, such as a share's root or a shared document.
export type PathAt = { ownerId: string; mountId: string; pathId: string };

const pathOf = (client: Client, at: PathAt) =>
    client.api.drive({ ownerId: at.ownerId })({ mountId: at.mountId }).path({ pathId: at.pathId });

// The ACL change that gives the grantee a level; the server replaces an entry it holds for the same id.
export function grantDelta(level: ShareLevel | 'none', ref: string): DriveACLDelta {
    if (level === 'none') return { remove: [ref] };
    return { add: [{ id: ref, read: true, write: level === 'rw' }] };
}

export function levelIn(acl: readonly DriveACL[] | null, ref: string): ShareLevel | 'none' {
    const entry = acl?.find((e) => e.id === ref);
    if (!entry?.read) return 'none';
    return entry.write ? 'rw' : 'r';
}

// The owner gives the grantee another level, logged on the grant from the moment it is sent; the change answers
// 'unknown' as its level when its answer was unclear.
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

// After a change with no clear answer, the stored ACL says which level it left: the change takes that level and
// ends with this read's answer, so it no longer races what comes after.
export async function settleGrant<L extends Level>(
    run: Run,
    owner: User,
    op: OpSpec,
    at: PathAt,
    log: AccessChange<L>[],
    levelOf: (acl: readonly DriveACL[] | null) => L | 'none',
): Promise<boolean> {
    const answer = await pathOf(owner, at).get();
    if ((await judge(run, owner, op, answer)) !== 'ok' || answer.data === null) return false;
    settleChanges(log, levelOf(answer.data.acl));
    return true;
}

// The level a read of the stored grant found, which every change without a clear answer left, answered now.
export function settleChanges<L extends Level>(log: AccessChange<L>[], level: L | 'none'): void {
    for (const change of log.filter((c) => c.level === 'unknown')) {
        change.level = level;
        change.to = Date.now();
    }
}

// A change the seed or the final step makes outside chaos, which must answer.
export async function setGrant(
    owner: Client,
    at: PathAt,
    grantee: Client,
    log: AccessChange<ShareLevel>[],
    level: ShareLevel | 'none',
): Promise<void> {
    const change = startChange(log, level);
    await must(
        `grant ${level} to ${grantee.email} on ${at.pathId}`,
        pathOf(owner, at).acl.put(grantDelta(level, grantee.id)),
    );
    endChange(change, 'ok');
}
