// What the soak reads of the stack's queues, from outside eigen-api: the pending uploads of every mount, counted by the
// drive check inside the container under the API's data root, and Postfix's queue. Chaos waits for the upload queues
// after a MinIO pause, the final check for both, and the health probe samples Postfix's.

import { join } from 'node:path';
import type { Stack } from './client';
import type { CheckInput, PendingReport } from './drive-check';
import { inContainer, poll, sh } from './lib';

// Where eigen-api keeps its data inside its container, and where a mount's database and bytes sit under it.
export const DATA_ROOT = '/app/data';
export const mountPath = (home: string, id: string, mountId: string) => `${home}/${id}/mounts/${mountId}`;
export const DRIVE_CHECK = join(import.meta.dir, 'drive-check.ts');

// The pending uploads of every mount, which a queue anywhere, such as a document's, holds, and how many of them were
// enqueued at or before `since`.
async function pendingUploads(stack: Stack, since: number): Promise<PendingReport[]> {
    const input: CheckInput = { mode: 'pending', root: DATA_ROOT, mounts: mountPath('{home,team}', '*', '*'), since };
    return JSON.parse(await inContainer(stack, DRIVE_CHECK, JSON.stringify(input)));
}

// Null once every upload enqueued by `since` has left its queue, else what is left when `until` passes. A database
// copied as the API wrote it may not read, so a failed count is tried again.
export async function drained(stack: Stack, since: number, until: number): Promise<string | null> {
    const left = async (): Promise<string | null> => {
        try {
            const mounts = await pendingUploads(stack, since);
            const older = mounts.flatMap((mount) => (mount.older > 0 ? [`${mount.label} ${mount.older}`] : []));
            return older.length === 0 ? null : older.join(', ');
        } catch (error) {
            return String(error).slice(0, 300);
        }
    };
    return poll(until, 5000, left, (value) => value === null);
}

// One row of Postfix's queue, as `postqueue -j` writes it a JSON object a line, its arrival_time in Unix seconds.
type QueueRow = {
    queue_name: string;
    queue_id: string;
    arrival_time: number;
    recipients: { address: string; delay_reason?: string }[];
};

export async function mailQueue(stack: Stack): Promise<QueueRow[]> {
    const { code, out } = await sh(['docker', 'exec', stack.postfix, 'postqueue', '-j']);
    if (code !== 0) throw new Error(`postqueue -j: ${out}`);
    return out
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line));
}

// Null once Postfix's queue is empty, else each row's recipients and reasons when `until` passes. A row the API
// deferred during a restart or kill waits out Postfix's backoff, so each round has Postfix retry every row at once:
// a retry that met an API still starting is deferred under backoff again.
export async function mailDrained(stack: Stack, until: number): Promise<string | null> {
    const left = async (): Promise<string | null> => {
        const flushed = await sh(['docker', 'exec', stack.postfix, 'postqueue', '-f']);
        if (flushed.code !== 0) return `postqueue -f: ${flushed.out}`;
        try {
            const rows = (await mailQueue(stack)).flatMap((row) =>
                row.recipients.map((r) => `${row.queue_id} to ${r.address}: ${r.delay_reason ?? row.queue_name}`),
            );
            return rows.length === 0 ? null : rows.join('; ').slice(0, 500);
        } catch (error) {
            return String(error).slice(0, 300);
        }
    };
    return poll(until, 5000, left, (value) => value === null);
}
