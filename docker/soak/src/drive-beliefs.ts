// What a soak user believes of one area of a drive: each item's parent, name, hash and state, live, trashed or gone,
// changed by each op as the mount changes it, such as a trash taking a folder's subtree along, and for a share the
// grant's access log, which judges the grantee's ops and reads against the ACL and members the server answers. The
// Drive domain keeps one area per user and drive and compares them with the server at the end.

import type { DriveACL, DriveACLDelta, EffectiveMember } from '@workspace/lib/types/drive-access';
import type { AccessChange, Window } from './lib';
import { expectedAccess } from './lib';

type ItemState = 'live' | 'trashed' | 'gone';

type Item = {
    id: string;
    type: 'file' | 'folder';
    name: string;
    parent: string;
    sha?: string;
    state: ItemState;
    // On a trash root, the folder it left.
    trashedFrom?: string;
    // An op on it got no clear answer, so the final check accepts any state but gone.
    uncertain?: boolean;
    // That op was a delete for good, so the item may be gone too.
    mayBeGone?: boolean;
    // That op was a move, so the item may sit under what a later delete for good takes.
    mayHaveMoved?: boolean;
};

// What a share gives its grantee: read and write, or read only.
export type ShareLevel = 'rw' | 'r';

export type Area = {
    kind: 'own' | 'team' | 'share';
    user: number;
    owner: string;
    mount: string;
    mountRoot: string;
    root: string;
    s3: boolean;
    items: Record<string, Item>;
    // On a share, every change to the grantee's entry on its root, the seed's grant first.
    access: AccessChange<ShareLevel>[];
};

type NewItem = Pick<Item, 'id' | 'type' | 'name' | 'parent' | 'sha'>;

export function newArea(spec: Omit<Area, 'items' | 'access'>): Area {
    return { ...spec, items: {}, access: [] };
}

// What the grantee may count on through an op's span on a share, a write under read-only access judged as one under
// none; undefined on an area no grant reaches.
export function shareAccess(
    area: Area,
    span: { from: number; to: number },
    windows: readonly Window[],
    write: boolean,
): ShareLevel | 'none' | 'race' | undefined {
    if (area.kind !== 'share') return undefined;
    const level = expectedAccess(area.access, span, windows);
    return write && level === 'r' ? 'none' : level;
}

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

// What is wrong with a share's members for the level the grantee certainly has, or null: only its owner, with full
// access, and the grantee at that level may be there.
export function membersProblem(
    members: readonly EffectiveMember[],
    owner: string,
    grantee: string,
    level: ShareLevel | 'none',
): string | null {
    const has = (m: EffectiveMember | undefined): ShareLevel | 'none' => (m?.read ? (m.write ? 'rw' : 'r') : 'none');
    if (has(members.find((m) => m.ref === owner)) !== 'rw') return `the owner ${owner} is no full member`;
    const got = has(members.find((m) => m.ref === grantee));
    if (got !== level) return `the grantee ${grantee} has ${got}, believed ${level}`;
    const others = members.filter((m) => m.ref !== owner && m.ref !== grantee && (m.read || m.write));
    return others.length > 0 ? `${others.map((m) => m.ref).join(', ')} may reach it too` : null;
}

export function addItem(area: Area, item: NewItem): void {
    area.items[item.id] = { ...item, state: 'live' };
}

export function rename(area: Area, id: string, name: string): void {
    area.items[id].name = name;
}

export function move(area: Area, ids: readonly string[], target: string, failed: readonly string[]): void {
    for (const id of ids) if (!failed.includes(id)) area.items[id].parent = target;
}

// The owner moved a live item out of one area into a folder of another on the same mount, and its subtree goes along.
export function moveOut(from: Area, to: Area, id: string, parent: string): void {
    for (const under of below(from, id)) {
        to.items[under] = from.items[under];
        delete from.items[under];
    }
    to.items[id].parent = parent;
}

// The item and everything under it by parent; a trash root hangs under the mount root, so it is no part of it.
export function below(area: Area, id: string): string[] {
    const found = [id];
    for (let i = 0; i < found.length; i++) {
        for (const item of Object.values(area.items)) if (item.parent === found[i]) found.push(item.id);
    }
    return found;
}

export function trash(area: Area, ids: readonly string[], failed: readonly string[]): void {
    for (const id of ids) {
        const item = area.items[id];
        if (failed.includes(id)) continue;
        for (const under of below(area, id).slice(1)) {
            if (area.items[under].state === 'live') area.items[under].state = 'trashed';
        }
        Object.assign(item, { state: 'trashed', trashedFrom: item.parent, parent: area.mountRoot });
    }
}

// The ids come through restorable(), so no item lands in a folder another of them brings back, and order can't matter.
// The mount may give a restored item a free name beside its old one, so `names` holds each name read back after the
// restore; an item whose read got no answer becomes uncertain.
export function restore(
    area: Area,
    ids: readonly string[],
    failed: readonly string[],
    names: ReadonlyMap<string, string>,
): void {
    for (const id of ids) {
        const item = area.items[id];
        if (failed.includes(id) || item.trashedFrom === undefined) continue;
        // The mount puts it back in the folder it left while that is live, else at the mount root.
        const from = item.trashedFrom;
        const folder = from === area.root || from === area.mountRoot ? undefined : area.items[from];
        if (folder?.uncertain) {
            unsure(area, [id], 'moved');
            continue;
        }
        const parent = folder === undefined || folder.state === 'live' ? from : area.mountRoot;
        Object.assign(item, { state: 'live', parent, trashedFrom: undefined });
        for (const under of below(area, id).slice(1)) {
            const child = area.items[under];
            if (child.state === 'trashed' && child.trashedFrom === undefined) child.state = 'live';
        }
        const name = names.get(id);
        if (name === undefined) unsure(area, [id]);
        else item.name = name;
    }
}

// The server takes along only the document parts trashed from inside, and no soak item is one, so a plain item
// trashed from inside stays in the trash.
export function purge(area: Area, ids: readonly string[], failed: readonly string[]): void {
    for (const id of ids) {
        if (failed.includes(id)) continue;
        for (const gone of below(area, id)) area.items[gone].state = 'gone';
    }
    for (const item of Object.values(area.items)) if (item.mayHaveMoved) item.mayBeGone = true;
}

// `gone` for a delete for good, `moved` for a move or a restore that may have landed elsewhere.
export function unsure(area: Area, ids: readonly string[], risk?: 'gone' | 'moved'): void {
    for (const id of ids) {
        for (const under of below(area, id)) {
            area.items[under].uncertain = true;
            if (risk === 'gone') area.items[under].mayBeGone = true;
            if (risk === 'moved') area.items[under].mayHaveMoved = true;
        }
    }
}

// Trash roots to restore at once whose landing no other chosen root holds, so the order of the restore can't matter.
export function restorable(area: Area, ids: readonly string[]): string[] {
    return ids.filter((id) => {
        const from = area.items[id].trashedFrom;
        return !ids.some((other) => other !== id && from !== undefined && below(area, other).includes(from));
    });
}

export function certainLive(area: Area): Item[] {
    return Object.values(area.items).filter((item) => item.state === 'live' && !item.uncertain);
}

// `name` or the numbered name a create picks beside it, such as `photo (2).jpg`, for an upload's or a copy's answer.
// The server numbers on from a name that already ends in a number, so `photo (2).jpg` may land as `photo (3).jpg`.
export function nameFits(name: string, actual: string): boolean {
    if (actual === name) return true;
    const dot = name.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    const base = stem.replace(/ \(\d+\)$/, '');
    return (
        actual.startsWith(`${base} (`) &&
        actual.endsWith(`)${ext}`) &&
        /^ \(\d+\)$/.test(actual.slice(base.length, actual.length - ext.length))
    );
}

// Each source's copy in the listing of a copied folder, which holds the subtree under the names it had.
export function copiesIn<P extends { type: string; name: string }>(
    sources: readonly Item[],
    listing: readonly P[],
): Map<string, P> {
    const found = new Map<string, P>();
    for (const source of sources) {
        const made = listing.find((path) => path.type === source.type && path.name === source.name);
        if (made) found.set(source.id, made);
    }
    return found;
}
