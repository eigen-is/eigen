// Names the folders and messages of a mailbox as paths in a zip. A Maildir folder's directory name, such as
// `.Clients.Acme` or the root of the inbox, becomes a nested path with the labels Eigen shows, and every name is made
// safe for the computers that unpack it: no separator or character Windows refuses, and no two names that a Mac or
// Windows would take for one.

import { MAILBOX_INBOX, mailboxDisplayName, SIDEBAR_MAILBOXES } from '@workspace/lib/constants/mailboxes';
import { getUniqueFileName } from '../drive/naming';
import { foldName } from '../mount/names';

// The Maildir root is the inbox, and a dot directory spelled INBOX holds folders below it.
const ROOT_DIR = '';
const INBOX_DIR = `.${MAILBOX_INBOX}`;
const LABELS = new Map<string, string>(SIDEBAR_MAILBOXES.map(({ path, label }) => [path, label]));

const REFUSED_CHARACTERS = /[/\\:*?"<>|\p{Cc}]/gu;
const TRAILING_DOTS_AND_SPACES = /[. ]+$/;
const WINDOWS_DEVICE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?=\.|$)/i;

// Windows drops trailing dots and spaces, so `a.` and `a` would be one name, and refuses a device name whatever follows.
export function zipSafeName(name: string): string {
    const safe = name
        .toWellFormed()
        .normalize('NFC')
        .replace(REFUSED_CHARACTERS, '_')
        .replace(TRAILING_DOTS_AND_SPACES, '');
    return safe === '' ? '_' : safe.replace(WINDOWS_DEVICE, '$1_');
}

// The path in the zip of each folder directory, without its trailing slash. The directories come in the order that
// keeps a name, so the standard six go first. A parent that is not on disk still takes its path, so two children agree.
export function zipFolderPaths(dirs: readonly string[]): Map<string, string> {
    const paths = new Map<string, string>();
    const taken = new Set<string>();
    const pathOf = (dir: string): string => {
        const known = paths.get(dir);
        if (known !== undefined) return known;
        const dot = dir.lastIndexOf('.');
        const segment = dir === ROOT_DIR ? MAILBOX_INBOX : dir.slice(dot + 1);
        let path: string;
        if (dot > 0) {
            const parentDir = dir.slice(0, dot);
            path = claim(taken, pathOf(parentDir === INBOX_DIR ? ROOT_DIR : parentDir), safeSegment(segment));
        } else {
            path = claim(taken, null, LABELS.get(segment) ?? safeSegment(segment));
        }
        paths.set(dir, path);
        return path;
    };
    return new Map(dirs.map((dir) => [dir, pathOf(dir)]));
}

// Each message is `<id>.eml` in its folder's path, as the download of one message names it.
export function zipMessagePaths(): (folderPath: string, id: string) => string {
    const taken = new Set<string>();
    return (folderPath, id) => claim(taken, folderPath, zipSafeName(`${id}.eml`));
}

function safeSegment(segment: string): string {
    return zipSafeName(mailboxDisplayName(segment));
}

// The name below `parent`, numbered when a name that folds alike is taken there.
function claim(taken: Set<string>, parent: string | null, name: string): string {
    const pathOf = (free: string) => (parent === null ? free : `${parent}/${free}`);
    let path = pathOf(name);
    if (taken.has(foldName(path))) path = pathOf(getUniqueFileName(name, (free) => taken.has(foldName(pathOf(free)))));
    taken.add(foldName(path));
    return path;
}
