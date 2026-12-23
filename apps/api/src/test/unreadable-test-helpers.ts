// Makes one file unreadable while a test runs, as a failing disk or wrong permissions do, so storage and settings
// tests can prove that code tells a file it can't read from one that is gone. Root reads through any mode, so a test
// that uses it is a testUnlessRoot.

import { test } from 'bun:test';
import { chmodSync, mkdtempSync, renameSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { TEST_DATA_DIR } from './test-env';

export const testUnlessRoot = test.skipIf(process.getuid?.() === 0);

// 'folder' moves the file into a folder nobody may enter and leaves a link in its place: even a stat fails, while a
// rename over the name still works. 'file' takes the file's own read right, so only an open fails.
export async function whileUnreadable<T>(
    filePath: string,
    locked: 'folder' | 'file',
    run: () => Promise<T>,
): Promise<T> {
    let target = filePath;
    if (locked === 'folder') {
        target = mkdtempSync(join(TEST_DATA_DIR, 'locked-'));
        renameSync(filePath, join(target, 'file'));
        symlinkSync(join(target, 'file'), filePath);
    }
    chmodSync(target, 0);
    try {
        return await run();
    } finally {
        chmodSync(target, 0o700);
    }
}
