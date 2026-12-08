// Picks a free name beside existing ones by adding a number, such as `photo (2).jpg`, for a create that
// would collide with a sibling, such as an upload, a copy or a restore. Creates into one folder run at
// once, so the name a running create picked counts as taken until that create ends. The API is one
// process, which holds the data dir's instance lock, so this one map sees every create.

import type { Mount } from '../mount';
import { foldName, MAX_NAME_BYTES } from '../mount/names';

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
        ownerId: mount.history.ownerId,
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

// The first numbered name that is not taken, such as `photo (2).jpg`.
export function getUniqueFileName(name: string, isTaken: (candidate: string) => boolean): string {
    // A leading dot starts a dotfile, not an extension, the same as in buildStorageKey.
    const dotIndex = name.lastIndexOf('.');
    const ext = dotIndex > 0 ? name.slice(dotIndex) : '';
    let base = dotIndex > 0 ? name.slice(0, dotIndex) : name;

    const suffixMatch = base.match(/ \((\d+)\)$/);
    let counter = suffixMatch ? parseInt(suffixMatch[1], 10) : 1;
    if (suffixMatch) {
        base = base.slice(0, -suffixMatch[0].length);
    }

    do {
        counter++;
        const candidate = fitName(base, ` (${counter})${ext}`);
        if (!isTaken(candidate)) {
            return candidate;
        }
    } while (counter < 10000);

    return fitName(base, ` (${Date.now()})${ext}`);
}

// Trims the stem so the suffixed name still passes validateName: a name already at the byte limit
// would otherwise dedup to one the mount refuses. Whole code points, so a trim never splits a pair.
function fitName(base: string, suffix: string): string {
    const stem = Array.from(base);
    while (stem.length > 0 && Buffer.byteLength(stem.join('') + suffix, 'utf8') > MAX_NAME_BYTES) stem.pop();
    return `${stem.join('')}${suffix}`;
}
