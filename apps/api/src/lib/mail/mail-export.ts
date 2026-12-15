// Answers a download of a whole mailbox, a person's or a team's, as one zip that is streamed while it is made: a
// folder in the zip for each Maildir folder on disk and one `.eml` per message, its file as it is. The export route
// calls serveMailExport once the caller may open the mailbox, and the download ends with that access. Each name is made safe for the computers that unpack
// it, so no separator, no character Windows refuses and no two names a Mac or Windows would take for one.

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

const REFUSED_CHARACTERS = /[/\\:*?"<>|\p{Cc}]/gu;
const TRAILING_DOTS_AND_SPACES = /[. ]+$/;
const WINDOWS_DEVICE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?=\.|$)/i;

export async function serveMailExport(mail: Mail, ownerId: string, sessionId: string): Promise<Response> {
    const dirs = await mail.exportFolders();
    return zipResponse(
        `${mail.home.mailAddress}.zip`,
        (onClosing) => mail.home.hold(onClosing),
        'The mailbox closed during a download',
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
    const folderPath = zipFolderPaths(dirs);
    const messagePath = zipMessagePaths();
    for await (const item of mail.exportMessages(dirs)) {
        await eventLoopTurn();
        const user = await getSessionUser(sessionId);
        if (!user) throw new ApiError(401, 'The session ended during a download');
        await requireSelfOrMember(ownerId, user.id);
        if (!('id' in item)) {
            yield { name: `${folderPath(item.dir)}/`, modified: item.modified };
            continue;
        }
        const message = await item.read();
        if (!message) continue;
        yield { name: messagePath(folderPath(item.dir), item.id), modified: message.modified, data: message.bytes };
    }
}

// The path in the zip of each folder directory, without its trailing slash. The directories come in the order that
// keeps a name, so the standard six go first. A parent that is not on disk still takes its path, so two children agree.
export function zipFolderPaths(dirs: readonly string[]): (dir: string) => string {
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
    for (const dir of dirs) pathOf(dir);
    return pathOf;
}

// Each message is `<id>.eml` in its folder's path, as the download of one message names it.
export function zipMessagePaths(): (folderPath: string, id: string) => string {
    const taken = new Set<string>();
    return (folderPath, id) => claim(taken, folderPath, zipSafeName(`${id}.eml`));
}

// Windows drops trailing dots and spaces, so `a.` and `a` would be one name, and refuses a device name whatever follows.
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

// The name below `parent`, numbered when a name that folds alike is taken there.
function claim(taken: Set<string>, parent: string | null, name: string): string {
    const pathOf = (free: string) => (parent === null ? free : `${parent}/${free}`);
    let path = pathOf(name);
    if (taken.has(foldName(path))) path = pathOf(getUniqueFileName(name, (free) => taken.has(foldName(pathOf(free)))));
    taken.add(foldName(path));
    return path;
}
