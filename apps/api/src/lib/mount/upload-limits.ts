// The part of the S3 upload pipeline the whole server shares: a limit on parallel uploads per S3 destination,
// the wait between retries, and the deadline for uploads when the server shuts down. Each mount's upload queue
// is its own and schedules its own retries, but these three must be the same for every mount, so they
// live here. Nothing here holds user data, only bucket keys and one deadline.

import { Semaphore } from '../../utils/semaphore';

// One limiter per S3 destination, its endpoint and bucket: a provider limits the rate per destination, and a slow one
// must hold up only its own uploads.
const MAX_CONCURRENT_UPLOADS_PER_DESTINATION = 4;
const semaphores = new Map<string, Semaphore>();

export function getUploadSemaphore(destinationKey: string): Semaphore {
    let semaphore = semaphores.get(destinationKey);
    if (!semaphore) {
        semaphore = new Semaphore(MAX_CONCURRENT_UPLOADS_PER_DESTINATION);
        semaphores.set(destinationKey, semaphore);
    }
    return semaphore;
}

// The time by which every queue must have flushed, set only when the process shuts down. An idle close flushes nothing,
// as its pending uploads run at the next open.
let shutdownDrainDeadline: number | null = null;

export function setShutdownDrainDeadline(deadline: number | null): void {
    shutdownDrainDeadline = deadline;
}

export function getShutdownDrainDeadline(): number | null {
    return shutdownDrainDeadline;
}

// Full jitter, so a backend that recovers isn't hit by every retry at once.
export function uploadBackoffMs(attempt: number): number {
    const ceiling = Math.min(60_000, 1_000 * 2 ** Math.min(attempt, 10));
    return Math.floor(Math.random() * ceiling);
}
