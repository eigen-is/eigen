// Picks a free name beside existing ones by adding a number, such as `photo (2).jpg`, for a create that
// would collide with a sibling, such as an upload, a copy or a restore. Creates into one folder run at
// once, so the name a running create picked counts as taken until that create ends. The API is one
// process, which holds the data dir's instance lock, so this one map sees every create.

import { fitName } from '@workspace/lib/validation';
import type { Mount } from '../mount';
import { foldName } from '../mount/names';

// The folder a create puts its item in, and whether a live child there has a name. The read is synchronous and
// takes one row, so no other create lands between it and the reservation that follows, and a big folder stays quick.
export type NameFolder = {
    ownerId: string;
    mountId: string;
    parentId: string;
    isTaken: (name: string) => boolean;
};

// A folder of a mount, read through the mount's synchronous name check.
export function folderIn(mount: Mount, parentId: string): NameFolder {
    return {
        ownerId: mount.ownerId,
        mountId: mount.id,
        parentId,
        isTaken: (name) => mount.hasLiveChild(parentId, name),
    };
}

// The folded names of the creates still running, by folder. A finished create's row is in the folder,
// so its name no longer needs an entry here.
const namesInFlight = new Map<string, Set<string>>();

// Calls create with a name no sibling has and no other running create picked. Nothing waits: two creates
// of one name at once each get their own name, however many there are.
export async function withFreeName<T>(
    folder: NameFolder,
    desired: string,
    create: (name: string) => Promise<T>,
): Promise<T> {
    const key = `${folder.ownerId}/${folder.mountId}/${folder.parentId}`;
    const inFlight = namesInFlight.get(key) ?? new Set<string>();
    namesInFlight.set(key, inFlight);

    // No await from here to the add, so the pick and the reservation are one step.
    const taken = (name: string) => folder.isTaken(name) || inFlight.has(foldName(name));
    const name = taken(desired) ? getUniqueFileName(desired, taken) : desired;
    const folded = foldName(name);
    inFlight.add(folded);

    try {
        return await create(name);
    } finally {
        // Whatever the create left in the folder has its row there by now, so the folder read covers it.
        inFlight.delete(folded);
        if (inFlight.size === 0) namesInFlight.delete(key);
    }
}

// The name with a free number, such as `photo (2).jpg`. Where the taken numbers have a gap, it may skip that gap.
export function getUniqueFileName(name: string, isTaken: (candidate: string) => boolean): string {
    // A leading dot starts a dotfile, not an extension, the same as in buildStorageKey.
    const dotIndex = name.lastIndexOf('.');
    const ext = dotIndex > 0 ? name.slice(dotIndex) : '';
    const stem = dotIndex > 0 ? name.slice(0, dotIndex) : name;

    // A number of more digits, such as a time stamp down to the microsecond, is part of the name and not a count.
    const numbered = stem.match(/ \((\d{1,15})\)$/);
    const base = numbered ? stem.slice(0, numbered.index) : stem;
    const withNumber = (number: bigint) => fitName(base, ` (${number})${ext}`);

    // A bigint stays exact however far the steps go, so every number gives a new name and the search ends.
    let free = numbered ? BigInt(numbered[1]) + 1n : 2n;
    let step = 1n;
    while (isTaken(withNumber(free))) {
        free += step;
        step *= 2n;
    }
    // The last taken number is half a step below the free one, so the first check back is a quarter below it.
    for (step /= 4n; step > 0n; step /= 2n) {
        if (!isTaken(withNumber(free - step))) free -= step;
    }
    return withNumber(free);
}

// Hands out each name as it is, or numbered when one given before folds alike. The name given last is kept per name, so
// thousands of one name don't each count from the start.
export function uniqueNames(): (name: string) => string {
    const given = new Map<string, string>();
    return (name) => {
        const folded = foldName(name);
        const last = given.get(folded);
        const free = last === undefined ? name : getUniqueFileName(last, (candidate) => given.has(foldName(candidate)));
        given.set(folded, free).set(foldName(free), free);
        return free;
    };
}
