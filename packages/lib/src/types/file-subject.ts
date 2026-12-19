// The shapes of a file that any surface can act on, such as a Drive item or a mail attachment, and of the
// file actions offered for it, such as Quick preview or a convert. Builders such as subjectFromPath make a
// subject, and FILE_ACTIONS lists the actions themselves.

import type { HotkeyChord } from '@tanstack/react-hotkeys';
import type { LucideIcon } from 'lucide-react';
import type { DrivePath } from './drive';
import type { DriveImportSource } from './drive-convert';
import type { Attachment } from './mail';

// One file a surface can act on, whatever holds it: its identity, and nothing that follows from it.
// Everything that follows from it, such as the key, the name, the mime type, the size and the URLs, comes
// from subjectInfo. So no consumer builds a route by hand, and no fact is stored twice.
export type FileSubject = (
    | { drive: DrivePath; mail?: undefined }
    // The part's own facts ride along: nothing is fetched to name a part or size it.
    | { drive?: undefined; mail: MailPartRef; part: Pick<Attachment, 'contentType' | 'filename' | 'size'> }
) & {
    // An attachment of a message or a container, not a file at a Drive location. It is saved as a set, and
    // converted only once it is saved to a folder the user picks, since a chat's copy sits in a hidden media
    // folder.
    attachment?: true;
    // The viewer cannot write where this file sits, as in the watched feed, so no row that writes beside it
    // applies. The surface that holds the file sets it from its own DriveCapabilities.
    readOnly?: true;
};

// One part of one message, by the RAW part index the mail routes address.
export type MailPartRef = { ownerId: string; messageId: string; index: number };

// What a surface reads off a subject, derived once by `subjectInfo`.
export type SubjectInfo = {
    // Identity for sibling matching: drive:{ownerId}:{mountId}:{id} or mail:{ownerId}:{messageId}:{index}.
    key: string;
    name: string;
    mimeType: string;
    size: number;
    embedUrl: string;
    // Absent when there are no raw bytes to hand out: a folder, an Eigen container.
    downloadUrl?: string;
    thumbnailUrl?: string;
};

export type PreviewMode = 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'vcard' | 'eml' | 'ics' | 'fallback';

// Where an import reads its bytes: the Drive file itself, copied server-side, or the URL behind them.
export type FileImportSource = { drive: DriveImportSource; url?: undefined } | { drive?: undefined; url: string };

export type FileActionId =
    | 'quick-look'
    | 'download'
    | 'save-to-drive'
    | 'convert-to-sheet'
    | 'convert-to-document'
    | 'convert-to-slides'
    | 'import-contacts'
    | 'import-mail'
    | 'import-calendar';

// The menu group a file action's row sits in, named as MenuSections names it.
export type FileActionGroup = 'open' | 'convert' | 'output';

export type FileAction = {
    id: FileActionId;
    label: string;
    icon: LucideIcon;
    group: FileActionGroup;
    // Derived facts first: most rows decide on those alone and never look at what holds the file.
    applies: (info: SubjectInfo, subject: FileSubject) => boolean;
    // The route behind the row refuses a guest, so the row is hidden for one. `applies` cannot answer
    // this: it is handed the file, never the user.
    guestDenied?: true;
    // The row reaches the hosted mailbox, so a server without hosted mail hides it; the route refuses too.
    mailOnly?: true;
    // A visitor without a login may use the row; every other row needs one.
    visitorAllowed?: true;
    // The hotkey a listing runs the row with, such as Space in Drive's. Only a menu whose host binds it names it.
    shortcut?: HotkeyChord;
};
