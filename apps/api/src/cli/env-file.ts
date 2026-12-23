// Reads and writes .env.production the way Docker Compose reads it. A write changes only the lines whose value
// changed and appends new keys, so a rerun of setup keeps the operator's own lines and comments, and a write with
// nothing new leaves the file alone.

import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';

export function readEnvFile(path: string): Map<string, string> {
    const entries = new Map<string, string>();
    const text = readIfPresent(path);
    if (text === null) return entries;
    for (const line of parseEnvLines(text)) {
        if (line.key !== null) entries.set(line.key, line.value);
    }
    return entries;
}

// `entries` is the whole new content: lines of keys it lacks are dropped, a line whose value is unchanged
// stays byte-for-byte, and keys the file did not have are appended in insertion order. Unchanged text leaves the
// file alone: the running eigen-api mounts it by inode, and Compose recreates it only when a value changes.
export function writeEnvFile(path: string, entries: Map<string, string>): void {
    const before = readIfPresent(path);
    const text = before?.replace(/\n$/, '') ?? '';
    const lines = text ? parseEnvLines(text) : [];
    const out: string[] = [];
    const written = new Set<string>();
    for (const line of lines) {
        if (line.key === null) {
            out.push(line.raw);
            continue;
        }
        const value = entries.get(line.key);
        if (value === undefined) continue;
        out.push(value === line.value ? line.raw : `${line.key}=${formatEnvValue(value)}`);
        written.add(line.key);
    }
    for (const [key, value] of entries) {
        if (!written.has(key)) out.push(`${key}=${formatEnvValue(value)}`);
    }
    const after = `${out.join('\n')}\n`;
    if (after === before) return;
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, after, { mode: 0o600 });
    renameSync(temp, path);
}

// Throws on a file that is there but can't be read: taken as missing, it would be replaced and its secrets lost.
function readIfPresent(path: string): string | null {
    return statSync(path, { throwIfNoEntry: false }) ? readFileSync(path, 'utf8') : null;
}

type EnvLine = { raw: string; key: string | null; value: string };

const KEY_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*(.*)$/;
const BARE_SAFE = /^[\w.,:/@+=%-]*$/;

// Compose's dotenv rules, with one exception: configure never writes `$NAME` and reads it literally.
// - Single quotes are literal.
// - Double quotes and bare values read `$$` as `$`.
// - A bare value ends at ` #`.
// - The last duplicate key wins.
function parseEnvLines(text: string): EnvLine[] {
    return text.split('\n').map((raw) => {
        const match = raw.replace(/\r$/, '').match(KEY_LINE);
        if (!match) return { raw, key: null, value: '' };
        const [, key = '', rest = ''] = match;
        let value: string;
        if (rest.startsWith("'")) {
            const end = rest.indexOf("'", 1);
            value = rest.slice(1, end === -1 ? undefined : end);
        } else if (rest.startsWith('"')) {
            let inner = '';
            for (let i = 1; i < rest.length && rest[i] !== '"'; i++) {
                const escaped = rest[i] === '\\' ? rest[i + 1] : undefined;
                if (escaped === undefined) {
                    inner += rest[i];
                    continue;
                }
                inner += escaped === 'n' ? '\n' : escaped === '\\' || escaped === '"' ? escaped : `\\${escaped}`;
                i++;
            }
            value = inner.replaceAll('$$', '$');
        } else {
            value = rest
                .replace(/\s+#.*$/, '')
                .trim()
                .replaceAll('$$', '$');
        }
        return { raw, key, value };
    });
}

function formatEnvValue(value: string): string {
    if (/[\n\r]/.test(value)) throw new Error('An env file value cannot span lines');
    if (BARE_SAFE.test(value)) return value;
    if (!value.includes("'")) return `'${value}'`;
    return `"${value
        .replaceAll('\\', '\\\\')
        .replaceAll('"', '\\"')
        .replaceAll('$', () => '$$')}"`;
}
