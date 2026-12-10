// Small timing helpers for the server's own code. time and timeSync log a work step that takes longer than it should,
// such as opening a database or parsing a large message, so a slow request in the logs names its cause.
// settlesWithin bounds a wait, such as the shutdown's wait for running work.

const SLOW_THRESHOLD_MS = 100;

export async function time<T>(label: string, fn: () => Promise<T> | T): Promise<T> {
    const start = Bun.nanoseconds();
    try {
        return await fn();
    } finally {
        logIfSlow(label, start);
    }
}

// For a step that blocks the event loop. It costs two clock reads, so it may wrap a call that runs per message.
export function timeSync<T>(label: string, fn: () => T): T {
    const start = Bun.nanoseconds();
    try {
        return fn();
    } finally {
        logIfSlow(label, start);
    }
}

// Whether `promise` settles (a rejection counts) within `ms`; the timer never outlives the answer.
export async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settled = promise.then(
        () => true,
        () => true,
    );
    try {
        return await Promise.race([
            settled,
            new Promise<boolean>((resolve) => {
                timer = setTimeout(() => resolve(false), ms);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

function logIfSlow(label: string, start: number): void {
    const ms = (Bun.nanoseconds() - start) / 1_000_000;
    if (ms > SLOW_THRESHOLD_MS) console.log(`[timing] ${label} ${ms.toFixed(1)}ms`);
}
