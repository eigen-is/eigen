// The special mailboxes every Maildir carries: wire name (the DB column, SSE payloads), IMAP special-use
// flag and UI label, and which of them mail can be reported as spam from. Also how any folder's name is spelled on
// disk and shown, such as `Ärger` as `&AMQ-rger`, and which folders sit inside another. React-free so the API imports
// it.

export const MAILBOX_INBOX = 'INBOX';
export const MAILBOX_SENT = 'Sent';
export const MAILBOX_DRAFTS = 'Drafts';
export const MAILBOX_TRASH = 'Trash';
export const MAILBOX_JUNK = 'Junk';
export const MAILBOX_ARCHIVE = 'Archive';

export type StandardMailbox =
    | typeof MAILBOX_INBOX
    | typeof MAILBOX_SENT
    | typeof MAILBOX_DRAFTS
    | typeof MAILBOX_TRASH
    | typeof MAILBOX_JUNK
    | typeof MAILBOX_ARCHIVE;

type SpecialMailbox = {
    path: StandardMailbox;
    // RFC 6154 special-use attribute (plus `\Inbox`), as carried on every mailbox row's `flags`.
    flag: string;
    // What the UI calls it: `Junk` reads as "Spam".
    label: string;
};

const SPECIAL_MAILBOXES: Record<StandardMailbox, SpecialMailbox> = {
    [MAILBOX_INBOX]: { path: MAILBOX_INBOX, flag: '\\Inbox', label: 'Inbox' },
    [MAILBOX_SENT]: { path: MAILBOX_SENT, flag: '\\Sent', label: 'Sent' },
    [MAILBOX_DRAFTS]: { path: MAILBOX_DRAFTS, flag: '\\Drafts', label: 'Drafts' },
    [MAILBOX_TRASH]: { path: MAILBOX_TRASH, flag: '\\Trash', label: 'Trash' },
    [MAILBOX_JUNK]: { path: MAILBOX_JUNK, flag: '\\Junk', label: 'Spam' },
    [MAILBOX_ARCHIVE]: { path: MAILBOX_ARCHIVE, flag: '\\Archive', label: 'Archive' },
};

// The order a Home makes whichever of them its Maildir lacks.
export const STANDARD_MAILBOXES: readonly StandardMailbox[] = [
    MAILBOX_INBOX,
    MAILBOX_SENT,
    MAILBOX_DRAFTS,
    MAILBOX_TRASH,
    MAILBOX_JUNK,
    MAILBOX_ARCHIVE,
];

// The sidebar's order, which differs from the creation order above: drafts before sent, trash before archive.
export const SIDEBAR_MAILBOXES: readonly SpecialMailbox[] = (
    [MAILBOX_INBOX, MAILBOX_DRAFTS, MAILBOX_SENT, MAILBOX_JUNK, MAILBOX_TRASH, MAILBOX_ARCHIVE] as const
).map((path) => SPECIAL_MAILBOXES[path]);

// Every mailbox row carries one of these two; a special one adds its special-use flag after it.
const MAILBOX_HAS_CHILDREN_FLAG = '\\HasChildren';
const MAILBOX_NO_CHILDREN_FLAG = '\\HasNoChildren';

const BY_FLAG = new Map<string, SpecialMailbox>(Object.values(SPECIAL_MAILBOXES).map((box) => [box.flag, box]));

const STANDARD_BY_NAME = new Set<string>(STANDARD_MAILBOXES);

// The standard six fold case (INBOX is case-insensitive) and `/` folds onto Maildir++'s `.`, or the DB, SSE
// payloads and query keys would hold a second spelling of one folder. A custom folder keeps its own case.
export function canonicalMailbox(mailbox: string): string {
    const dotted = mailbox.replaceAll('/', '.');
    return STANDARD_MAILBOXES.find((m) => m.toLowerCase() === dotted.toLowerCase()) ?? dotted;
}

// Whether a name addresses one of the standard six. A `.archive` or `.INBOX` directory is Archive and the
// Maildir root under another spelling, never a folder of its own.
export function isStandardMailbox(mailbox: string): boolean {
    return STANDARD_BY_NAME.has(canonicalMailbox(mailbox));
}

// The spam filter is shared by every member, so the user's own outgoing mail must never teach it.
export function canReportSpam(mailbox: string): boolean {
    return mailbox !== MAILBOX_JUNK && mailbox !== MAILBOX_SENT && mailbox !== MAILBOX_DRAFTS;
}

// The mailbox in Mail's `/:ownerId/:mailbox` URL and in a list query key. A custom folder travels verbatim: the server
// case-folds only the standard names, so `Projects` lowercased would address no mailbox at all.
export function mailboxRouteSegment(mailbox: string): string {
    return isStandardMailbox(mailbox) ? mailbox.toLowerCase() : mailbox;
}

// The same segment in a URL built by hand or sent through the API client, which puts a path param in as it stands: a
// folder such as `Taxes#2` or `Q?A` would otherwise end at its `#` or `?`.
export function mailboxUrlSegment(mailbox: string): string {
    return encodeURIComponent(mailboxRouteSegment(mailbox));
}

// Whether a dot path is this folder or one inside it, so `Clients.Acme` is in `Clients` and `ClientsOld` is not.
export function isInFolder(mailbox: string, folder: string): boolean {
    return mailbox === folder || mailbox.startsWith(`${folder}.`);
}

// IMAP modified UTF-7 (RFC 3501 §5.1.3), Dovecot's spelling of a name with `&` or non-ASCII: `&…-` wraps base64
// of UTF-16BE with `,` for `/`, and `&-` is a literal `&`.
const MODIFIED_BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+,';
const MODIFIED_UTF7_RUN = /&([A-Za-z0-9+,]*)-/g;
// A literal `&`, or a run of what is not printable ASCII.
const ENCODED_RUN = /&|[^\x20-\x7e]+/g;

// A lone non-ASCII letter between ASCII ones encodes to five characters, so nearly every name of this many characters
// encodes within the 200 the store allows a folder name segment. The store refuses the rest.
export const MAILBOX_NAME_MAX_LENGTH = 66;

// A folder's own name as Dovecot stores it, so a folder Eigen makes is the one a mail app shows under that name.
export function encodeModifiedUtf7(segment: string): string {
    return segment.replace(ENCODED_RUN, (run) => {
        if (run === '&') return '&-';
        let acc = 0;
        let bits = 0;
        let encoded = '';
        for (let i = 0; i < run.length; i++) {
            acc = (acc << 16) | run.charCodeAt(i);
            bits += 16;
            while (bits >= 6) {
                bits -= 6;
                encoded += MODIFIED_BASE64[(acc >>> bits) & 0x3f];
            }
            acc &= (1 << bits) - 1;
        }
        if (bits > 0) encoded += MODIFIED_BASE64[(acc << (6 - bits)) & 0x3f];
        return `&${encoded}-`;
    });
}

function decodeModifiedUtf7(segment: string): string {
    return segment.replace(MODIFIED_UTF7_RUN, (raw, run: string) => {
        if (run === '') return '&';
        let acc = 0;
        let bits = 0;
        let decoded = '';
        for (const char of run) {
            acc = (acc << 6) | MODIFIED_BASE64.indexOf(char);
            bits += 6;
            if (bits >= 16) {
                bits -= 16;
                decoded += String.fromCharCode((acc >>> bits) & 0xffff);
                acc &= (1 << bits) - 1;
            }
        }
        // Leftover bits must be zero padding; anything else was never such a run, so show it as it stands.
        return bits < 6 && acc === 0 ? decoded : raw;
    });
}

// A custom folder's label — a standard one goes by its `SpecialMailbox.label`. The `.` delimiter is shown
// as the `/` a reader takes for nesting, and each segment in the letters it stands for.
export function mailboxDisplayName(mailbox: string): string {
    return mailbox.split('.').map(decodeModifiedUtf7).join('/');
}

// The special mailbox a mailbox row's flags identify, if any — a custom folder matches none.
export function specialMailboxFromFlags(flags: readonly string[]): SpecialMailbox | undefined {
    for (const flag of flags) {
        const box = BY_FLAG.get(flag);
        if (box) return box;
    }
    return undefined;
}

export function mailboxHasChildren(flags: readonly string[]): boolean {
    return flags.includes(MAILBOX_HAS_CHILDREN_FLAG);
}

// Children are read off the whole enumeration: Eigen nests no mailbox itself, but a Dovecot client may.
export function mailboxListFlags(mailbox: string, allMailboxes: readonly string[]): string[] {
    const prefix = `${mailbox}.`;
    const children = allMailboxes.some((path) => path.startsWith(prefix))
        ? MAILBOX_HAS_CHILDREN_FLAG
        : MAILBOX_NO_CHILDREN_FLAG;
    const box = Object.values(SPECIAL_MAILBOXES).find((special) => special.path === mailbox);
    return box ? [children, box.flag] : [children];
}
