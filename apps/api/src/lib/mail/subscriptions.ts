// Dovecot's subscriptions file, which lists the folders a mail app shows when it lists only subscribed ones, as
// Thunderbird does by default. The Maildir store adds a folder it makes here, renames one it renames and removes one
// it deletes, written under Dovecot's own lock and in its format, so Dovecot reads and edits the file after us. The
// store calls these outside its own lock, so a wait on Dovecot never holds a delivery.

import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import type { LocalFilesystem } from '../core';
import { isEnoent } from '../core';
import { errnoOf } from '../storage/deadline';

const SUBSCRIPTIONS = 'subscriptions';
const LOCK = 'subscriptions.lock';
const HEADER = 'V\t2\n\n';
// Dovecot's own numbers: it breaks a lock nobody changed for 30 seconds, and gives up waiting after 120.
const LOCK_STALE_MS = 30_000;
const LOCK_TIMEOUT_MS = 120_000;
const LOCK_RETRY_MS = 100;

// A nested name is one line with a tab between its parts, whatever the hierarchy separator.
function lineOf(mailbox: string): string {
    return mailbox.replaceAll('.', '\t');
}

function isUnder(line: string, parent: string): boolean {
    return line === parent || line.startsWith(`${parent}\t`);
}

export function subscribeMailbox(storage: LocalFilesystem, root: string, mailbox: string): Promise<void> {
    const line = lineOf(mailbox);
    return editSubscriptions(storage, root, (lines) => (lines.includes(line) ? lines : [...lines, line]));
}

export function renameSubscriptions(storage: LocalFilesystem, root: string, from: string, to: string): Promise<void> {
    const [old, next] = [lineOf(from), lineOf(to)];
    return editSubscriptions(storage, root, (lines) =>
        lines.map((line) => (isUnder(line, old) ? next + line.slice(old.length) : line)),
    );
}

export function unsubscribeMailbox(storage: LocalFilesystem, root: string, mailbox: string): Promise<void> {
    const line = lineOf(mailbox);
    return editSubscriptions(storage, root, (lines) => lines.filter((each) => !isUnder(each, line)));
}

// The new contents go into the lock file, which then replaces the file by a rename, as Dovecot's dotlock does.
async function editSubscriptions(
    storage: LocalFilesystem,
    root: string,
    edit: (lines: readonly string[]) => readonly string[],
): Promise<void> {
    const file = path.join(root, SUBSCRIPTIONS);
    const lock = path.join(root, LOCK);
    await takeLock(storage.absolutePath(lock));
    let lines: string[];
    try {
        lines = await readLines(storage, file);
    } catch (e: unknown) {
        await storage.unlink(lock);
        throw e;
    }
    const edited = edit(lines);
    if (edited.join('\n') === lines.join('\n')) return storage.unlink(lock);
    // It removes the lock itself when it fails.
    await storage.replaceThrough(lock, file, HEADER + edited.map((line) => `${line}\n`).join(''));
}

async function readLines(storage: LocalFilesystem, file: string): Promise<string[]> {
    const text = (await storage.file(file).text().catch(nullIfGone)) ?? '';
    return (text.startsWith(HEADER) ? text.slice(HEADER.length) : text).split('\n').filter((line) => line !== '');
}

async function takeLock(lockPath: string): Promise<void> {
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    for (;;) {
        try {
            await (await fsp.open(lockPath, 'wx')).close();
            return;
        } catch (e: unknown) {
            if (errnoOf(e) !== 'EEXIST') throw e;
        }
        const held = await fsp.stat(lockPath).catch(nullIfGone);
        if (held && Date.now() - held.mtimeMs > LOCK_STALE_MS) {
            await fsp.unlink(lockPath).catch(nullIfGone);
            continue;
        }
        if (Date.now() > deadline) throw new Error(`Timed out waiting for ${lockPath}`);
        await Bun.sleep(LOCK_RETRY_MS);
    }
}

// Another process may remove the file between two steps, which is no failure.
function nullIfGone(e: unknown): null {
    if (isEnoent(e)) return null;
    throw e;
}
