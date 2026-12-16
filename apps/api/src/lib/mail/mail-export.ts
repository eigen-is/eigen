// Answers a download of a whole mailbox, a person's or a team's, as one zip that is streamed while it is made: a
// folder in the zip for each Maildir folder on disk and one `.eml` per message, its file as it is. The export route
// calls serveMailExport once the caller may open the mailbox, and the download ends with that access.

import { MAILBOX_INBOX, mailboxDisplayName, SIDEBAR_MAILBOXES } from '@workspace/lib/constants/mailboxes';
import { NAME_MAX_BYTES, truncateToBytes } from '@workspace/lib/validation';
import { requireSelfOrMember } from '../auth/access';
import { ApiError, eventLoopTurn } from '../core';
import type { ZipStreamEntry } from '../core/zip';
import { zipResponse } from '../core/zip-response';
import { uniqueNames } from '../drive/naming';
import { getSessionUser } from '../user';
import type { Mail } from './mail-domain';

const LABELS = new Map<string, string>(SIDEBAR_MAILBOXES.map(({ path, label }) => [path, label]));

export function serveMailExport(mail: Mail, ownerId: string, sessionId: string): Promise<Response> {
    return zipResponse(
        `${mail.home.mailAddress}.zip`,
        (onClosing) => mail.home.hold(onClosing),
        'The mailbox closed during a download',
        () => mailEntries(mail, ownerId, sessionId),
    );
}

// The session, and for a team the membership, is checked before each entry is sent, so a sign-out or a removal from the
// team ends the download.
async function* mailEntries(mail: Mail, ownerId: string, sessionId: string): AsyncGenerator<ZipStreamEntry> {
    const folderPath = zipFolderPaths();
    for await (const { dir, modified, message } of mail.exportMessages()) {
        await eventLoopTurn();
        const user = await getSessionUser(sessionId);
        if (!user) throw new ApiError(401, 'The session ended during a download');
        await requireSelfOrMember(ownerId, user.id);
        const folder = folderPath(dir);
        yield message
            ? { name: `${folder}/${message.id}.eml`, modified, data: message.bytes }
            : { name: `${folder}/`, modified };
    }
}

// A folder directory's path in the zip: `.Clients.Acme` is `Clients/Acme`, the root and `.INBOX` above a child are the
// inbox, and a name that folds like an earlier one beside it is numbered, so no two folders become one when unpacked.
export function zipFolderPaths(): (dir: string) => string {
    const paths = new Map<string, string>();
    const numbered = new Map<string, (name: string) => string>();
    const pathOf = (dir: string): string => {
        const known = paths.get(dir);
        if (known !== undefined) return known;
        const dot = dir.lastIndexOf('.');
        const parentDir = dir.slice(0, Math.max(dot, 0));
        const parent = parentDir && `${pathOf(parentDir === `.${MAILBOX_INBOX}` ? '' : parentDir)}/`;
        const segment = dir === '' ? MAILBOX_INBOX : dir.slice(dot + 1);
        const nameOf = numbered.get(parent) ?? uniqueNames();
        numbered.set(parent, nameOf);
        const path = parent + nameOf((!parent && LABELS.get(segment)) || safeSegment(segment));
        paths.set(dir, path);
        return path;
    };
    return pathOf;
}

// A decoded name can hold a separator, be `..` or be longer than on disk, and Windows refuses the other characters and
// a trailing dot or space.
function safeSegment(segment: string): string {
    const name = mailboxDisplayName(segment)
        .toWellFormed()
        .replace(/[/\\:*?"<>|\p{Cc}]/gu, '_');
    return truncateToBytes(name, NAME_MAX_BYTES).replace(/[. ]+$/, '') || '_';
}
