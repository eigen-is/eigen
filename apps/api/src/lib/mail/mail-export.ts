// Answers a download of a whole mailbox, a person's or a team's, as one zip that is streamed while it is made: a
// folder in the zip for each Maildir folder on disk and one `.eml` per message, its file as it is. The export route
// calls serveMailExport once the caller may open the mailbox, and the download ends with that access. Each name is
// made safe for the computers that unpack it, so no separator, no character Windows refuses and no two names a Mac or
// Windows would take for one.

import { MAILBOX_INBOX, mailboxDisplayName, SIDEBAR_MAILBOXES } from '@workspace/lib/constants/mailboxes';
import { requireSelfOrMember } from '../auth/access';
import { ApiError, eventLoopTurn } from '../core';
import type { ZipStreamEntry } from '../core/zip';
import { zipResponse } from '../core/zip-response';
import { getUniqueFileName } from '../drive/naming';
import { foldName } from '../mount/names';
import { getSessionUser } from '../user';
import type { Mail } from './mail-domain';
import { maildirFolder } from './mailutils';

// The Maildir root is the inbox, and a dot directory spelled INBOX holds folders below it.
const ROOT_DIR = maildirFolder('', MAILBOX_INBOX);
const INBOX_DIR = `.${MAILBOX_INBOX}`;
const LABELS = new Map<string, string>(SIDEBAR_MAILBOXES.map(({ path, label }) => [path, label]));

// A folder's path in the zip, and the folded names taken in it.
type ZipFolder = { path: string; taken: ReadonlySet<string> };

const REFUSED_CHARACTERS = /[/\\:*?"<>|\p{Cc}]/gu;
const TRAILING_DOTS_AND_SPACES = /[. ]+$/;
const WINDOWS_DEVICE = /^(CON|CONIN\$|CONOUT\$|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?=\.|$)/i;

export async function serveMailExport(mail: Mail, ownerId: string, sessionId: string): Promise<Response> {
    const dirs = await mail.exportFolders();
    return zipResponse(
        `${mail.home.mailAddress}.zip`,
        (onClosing) => mail.home.hold(onClosing),
        'The mailbox closed during a download',
        // No abort signal: the walk reads local files a message at a time, and the stream's return() ends it there.
        () => mailEntries(mail, dirs, ownerId, sessionId),
    );
}

// One folder and one message at a time, so a slow browser slows the reads. The session, and for a team the membership,
// is checked before each one is read, so a sign-out or a removal from the team ends the download.
async function* mailEntries(
    mail: Mail,
    dirs: readonly string[],
    ownerId: string,
    sessionId: string,
): AsyncGenerator<ZipStreamEntry> {
    const folderOf = zipFolders(dirs);
    let folder: { dir: string; messagePath: (id: string) => string } | undefined;
    for await (const item of mail.exportMessages(dirs)) {
        await eventLoopTurn();
        const user = await getSessionUser(sessionId);
        if (!user) throw new ApiError(401, 'The session ended during a download');
        await requireSelfOrMember(ownerId, user.id);
        if (folder?.dir !== item.dir) folder = { dir: item.dir, messagePath: zipMessagePaths(folderOf(item.dir)) };
        if (!('id' in item)) {
            yield { name: `${folderOf(item.dir).path}/`, modified: item.modified };
            continue;
        }
        const message = await item.read();
        if (!message) continue;
        yield { name: folder.messagePath(item.id), modified: message.modified, data: message.bytes };
    }
}

// The path in the zip of each folder directory, without its trailing slash, and the folded names its child folders
// take in it. The directories come in the order that keeps a name, so the standard six go first. A parent that is not
// on disk still takes its path, so two children agree.
export function zipFolders(dirs: readonly string[]): (dir: string) => ZipFolder {
    const folders = new Map<string, { path: string; taken: Set<string> }>();
    const top = new Set<string>();
    const folderOf = (dir: string) => {
        const known = folders.get(dir);
        if (known) return known;
        const dot = dir.lastIndexOf('.');
        const segment = dir === ROOT_DIR ? MAILBOX_INBOX : dir.slice(dot + 1);
        let path: string;
        if (dot > 0) {
            const parentDir = dir.slice(0, dot);
            const parent = folderOf(parentDir === INBOX_DIR ? ROOT_DIR : parentDir);
            path = `${parent.path}/${claim(parent.taken, safeSegment(segment))}`;
        } else {
            path = claim(top, LABELS.get(segment) ?? safeSegment(segment));
        }
        const folder = { path, taken: new Set<string>() };
        folders.set(dir, folder);
        return folder;
    };
    for (const dir of dirs) folderOf(dir);
    return folderOf;
}

// Each message is `<id>.eml` in its folder, as the download of one message names it, numbered against the folder's
// other messages and its child folders. The names live as long as the folder's walk.
export function zipMessagePaths({ path, taken }: ZipFolder): (id: string) => string {
    const names = new Set(taken);
    return (id) => `${path}/${claim(names, zipSafeName(`${id}.eml`))}`;
}

// Windows drops trailing dots and spaces, so `a.` and `a` would be one name, and refuses a device name
// whatever follows it.
export function zipSafeName(name: string): string {
    const safe = name
        .toWellFormed()
        .normalize('NFC')
        .replace(REFUSED_CHARACTERS, '_')
        .replace(TRAILING_DOTS_AND_SPACES, '');
    return safe === '' ? '_' : safe.replace(WINDOWS_DEVICE, '$1_');
}

function safeSegment(segment: string): string {
    return zipSafeName(mailboxDisplayName(segment));
}

// The name, numbered when a name that folds alike is taken beside it.
function claim(taken: Set<string>, name: string): string {
    const isTaken = (candidate: string) => taken.has(foldName(candidate));
    const free = isTaken(name) ? getUniqueFileName(name, isTaken) : name;
    taken.add(foldName(free));
    return free;
}
