// A small settings object kept in one JSON file, such as a home's settings or the server settings.
// It loads the file once, serves reads from memory and saves the whole object again on every change.
// A change deep-merges into what is there, so a caller sends only the fields it changes. An owner
// that is replaced while the server runs, such as a home, can refuse a late save and wait for the rest.

import { deepMerge } from '@workspace/lib/deep-merge';
import type { DeepPartial } from '@workspace/lib/types/util';
import type { LocalFilesystem } from './local-filesystem';
import { isEnoent } from './local-filesystem';

export class JsonStore<T extends Record<string, unknown>> {
    private data: T;
    // Every set waits for the one before it. Two saves at once could otherwise each start from the
    // same old data, and the one that lands last would undo the other.
    private writes: Promise<unknown> = Promise.resolve();

    public constructor(
        private fs: LocalFilesystem,
        private filename: string,
        private defaults: T,
        // Throws when a save comes too late, such as through a home that is closing.
        private refuseSet: () => void = () => {},
    ) {
        this.data = { ...defaults };
    }

    public async load(): Promise<void> {
        // A file that can't be read or parsed makes load reject. Otherwise the next set would save the defaults over it.
        try {
            this.data = deepMerge(this.defaults, await this.fs.file(this.filename).json());
        } catch (error) {
            if (!isEnoent(error)) throw error;
        }
    }

    public get(): T {
        return this.data;
    }

    // Memory shows a change only once it is on disk, so a failed save changes nothing.
    public async set(update: DeepPartial<T>): Promise<T> {
        this.refuseSet();
        const run = this.writes.then(async () => {
            const next = deepMerge(this.data, update);
            await this.fs.writeAtomic(this.filename, JSON.stringify(next, null, 2));
            this.data = next;
            return next;
        });
        this.writes = run.catch(() => {});
        return run;
    }

    // Done once every set so far is on disk or has failed.
    public settled(): Promise<unknown> {
        return this.writes;
    }
}
