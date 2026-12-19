// Reads the security log the way a test checks it: one UTC day's lines, parsed, or only the lines written since a
// count the test took first that carry its own member or IP. A test file's server logs into the file's own run
// folder, but all its tests share that log, so a test picks its own lines out of the day by what it knows.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getServerDataPath, SERVER_FILES } from '../lib/config/paths';

export function securityLogDayFile(day = today()): string {
    return join(getServerDataPath(SERVER_FILES.securityLog), `${day}.jsonl`);
}

export function securityLogText(day = today()): string {
    const file = securityLogDayFile(day);
    return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

export function securityLogLines(day = today()): Record<string, unknown>[] {
    return securityLogText(day)
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line));
}

// The lines written since a test read `before`, the count of the day's lines it took first, that carry every field of
// `mine`, such as its own member or IP: the file's other tests, and their background work, write into the same day.
export function securityLogLinesSince(
    before: number,
    mine: Record<string, unknown>,
    day = today(),
): Record<string, unknown>[] {
    const ours = (line: Record<string, unknown>) => Object.entries(mine).every(([key, value]) => line[key] === value);
    return securityLogLines(day).slice(before).filter(ours);
}

export function today(): string {
    return new Date().toISOString().slice(0, 10);
}
