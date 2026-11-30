// The worker a Session starts, for the tests, which have none: the worker's body on the test's own thread behind the
// Worker's face, in place of the real one for every test of the package. A message is taken at once and its posts are
// delivered at once, each crossing as a real post does, its typed arrays transferred. A test can hold the recalc
// back, to stand between a load and its values, keep the posts back, make a worker fail, as a throw in one does, and
// land a late post.

import type { FromWorker, ToWorker } from '../engine/book/book-worker';
import { BookWorker } from '../engine/book/book-worker';

type Workers = {
    // Every worker started so far, the newest last, with the messages it was posted.
    // `post` lands a message as one the browser held when the worker failed or ended: it ignores `terminated`. `take`
    // hands the worker a message with no Session, such as an entry at an index no log of a test has.
    started: {
        taken: ToWorker[];
        take: (message: ToWorker) => void;
        terminated: boolean;
        fail: () => void;
        recalc: () => void;
        post: (data: FromWorker) => void;
    }[];
    // While held, a worker computes only when the test calls its `recalc`.
    hold: (held: boolean) => void;
    // While kept, a worker's posts wait until the test calls `deliver`, as a real post lands in a later task: all of
    // them, or the oldest `count`.
    keep: (kept: boolean) => void;
    deliver: (count?: number) => void;
    // The next message that `breaks` says yes to throws in the worker.
    breakAt: (breaks: ((message: ToWorker) => boolean) | null) => void;
};

const started: Workers['started'] = [];
let held = false;
let breaks: ((message: ToWorker) => boolean) | null = null;
let kept = false;
const waiting: (() => void)[] = [];
class TestWorker {
    public onmessage: ((event: { data: FromWorker }) => void) | null = null;
    public onerror: (() => void) | null = null;
    public onmessageerror: (() => void) | null = null;
    private readonly body = new BookWorker((message, transfer) => {
        const data = structuredClone(message, { transfer });
        const land = () => {
            if (!this.entry.terminated) this.onmessage?.({ data });
        };
        if (kept) waiting.push(land);
        else land();
    });
    private readonly entry = {
        taken: [] as ToWorker[],
        terminated: false,
        fail: () => this.onerror?.(),
        recalc: () => this.body.recalc(),
        take: (message: ToWorker) => this.postMessage(message),
        post: (data: FromWorker) => this.onmessage?.({ data }),
    };

    public constructor() {
        started.push(this.entry);
    }

    public postMessage(message: ToWorker): void {
        this.entry.taken.push(message);
        if (breaks?.(message)) {
            this.onerror?.();
            return;
        }
        this.body.take(structuredClone(message));
        if (!held) this.body.recalc();
    }

    public terminate(): void {
        this.entry.terminated = true;
    }
}
Object.assign(globalThis, { Worker: TestWorker });

export const workers: Workers = {
    started,
    hold: (hold) => {
        held = hold;
    },
    keep: (keep) => {
        kept = keep;
    },
    deliver: (count = waiting.length) => {
        for (const land of waiting.splice(0, count)) land();
    },
    breakAt: (next) => {
        breaks = next;
    },
};
