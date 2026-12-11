// What a soak user believes of one area of a drive: each item's parent, name, hash and state, live, trashed or gone,
// changed by each op as the mount changes it, such as a trash taking a folder's subtree along. The Drive domain keeps
// one area per user and drive and compares them with the server at the end.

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
    // A restore may take a free name beside the old one.
    free?: boolean;
    // An op on it got no clear answer, so the final check accepts any state but gone.
    uncertain?: boolean;
    // That op was a delete for good, so the item may be gone too.
    mayBeGone?: boolean;
    // That op was a move, so the item may sit under what a later delete for good takes.
    mayHaveMoved?: boolean;
};

export type Area = {
    kind: 'own' | 'team' | 'share';
    user: number;
    owner: string;
    mount: string;
    mountRoot: string;
    root: string;
    s3: boolean;
    items: Record<string, Item>;
};

type NewItem = Pick<Item, 'id' | 'type' | 'name' | 'parent' | 'sha'>;

export function newArea(spec: Omit<Area, 'items'>): Area {
    return { ...spec, items: {} };
}

export function addItem(area: Area, item: NewItem): void {
    area.items[item.id] = { ...item, state: 'live' };
}

export function rename(area: Area, id: string, name: string): void {
    area.items[id].name = name;
    area.items[id].free = false;
}

export function move(area: Area, ids: readonly string[], target: string, failed: readonly string[]): void {
    for (const id of ids) if (!failed.includes(id)) area.items[id].parent = target;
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
export function restore(area: Area, ids: readonly string[], failed: readonly string[]): void {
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
        Object.assign(item, { state: 'live', parent, free: true, trashedFrom: undefined });
        for (const under of below(area, id).slice(1)) {
            const child = area.items[under];
            if (child.state === 'trashed' && child.trashedFrom === undefined) child.state = 'live';
        }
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

// `name` or the numbered name a create picks beside it, such as `photo (2).jpg`. The server numbers on from a name
// that already ends in a number, so `photo (2).jpg` may land as `photo (3).jpg`.
export function nameFits(name: string, actual: string, free: boolean): boolean {
    if (actual === name) return true;
    if (!free) return false;
    const dot = name.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    const base = stem.replace(/ \(\d+\)$/, '');
    return (
        actual.startsWith(`${base} (`) &&
        actual.endsWith(`)${ext}`) &&
        /^ \(\d+\)$/.test(actual.slice(base.length, actual.length - ext.length))
    );
}

// Each source's copy in the listing of a copied folder: its own name first, then a free name beside it that no other
// source took, as a source restored under a free name is copied under that name.
export function copiesIn<P extends { type: string; name: string }>(
    sources: readonly Item[],
    listing: readonly P[],
): Map<string, P> {
    const found = new Map<string, P>();
    const left = new Set(listing);
    for (const exact of [true, false]) {
        for (const source of sources) {
            if (found.has(source.id)) continue;
            const fits = (path: P) =>
                path.type === source.type &&
                (exact ? path.name === source.name : nameFits(source.name, path.name, source.free ?? false));
            const made = [...left].find(fits);
            if (made === undefined) continue;
            found.set(source.id, made);
            left.delete(made);
        }
    }
    return found;
}
