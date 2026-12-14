// The control characters a line of text from outside may not hold, such as a file name, a header or a calendar uid,
// the rule for a name looked up in a folder, how long a stored name may be, and truncateText and truncateToBytes, the
// one way to cut text to a length. The patterns here refuse the C0 range. The C1 range is one a pattern opts into, such
// as the message of a restart notice. The ranges are strings, because a TypeBox pattern takes one and compiles it
// without the u flag.

// C0 and DEL, which can split a header line or a path.
export const C0_CONTROL_RANGE = '\\x00-\\x1f\\x7f';
// C1, the control characters past DEL, which a terminal can read as an escape.
export const C1_CONTROL_RANGE = '\\x80-\\x9f';

export const CONTROL_CHARS = new RegExp(`[${C0_CONTROL_RANGE}]`);
export const NO_CONTROL_PATTERN = `^[^${C0_CONTROL_RANGE}]*$`;

// A name looked up in a folder, such as a Drive file's or a document's media file. A separator, `.` or `..` would reach
// outside it, and a control character would leave it unreachable over WebDAV (RFC 4918) and unarchivable.
export function isSafeFileName(name: string): boolean {
    if (name === '' || name === '.' || name === '..') return false;
    return !name.includes('/') && !name.includes('\\') && !CONTROL_CHARS.test(name);
}

// Filesystem ENAMETOOLONG is a byte limit, not a character limit.
export const NAME_MAX_BYTES = 255;

// The name with its suffix, such as ` (2).jpg`, its stem cut where the two would be longer than a name may be.
export function fitName(stem: string, suffix: string): string {
    const room = Math.max(0, NAME_MAX_BYTES - new TextEncoder().encode(suffix).length);
    return `${truncateToBytes(stem, room)}${suffix}`;
}

// Text cut to a length, for a value nobody typed into a field that stops there, such as a mail's subject that starts as
// a file's name. The length counts UTF-16 units, as an input's maxLength does, and the cut never splits a pair of them.
export function truncateText(text: string, max: number): string {
    if (text.length <= max) return text;
    return text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
}

// The same for a limit in UTF-8 bytes, such as a file system's. encodeInto writes whole characters only.
export function truncateToBytes(text: string, maxBytes: number): string {
    // A UTF-16 unit takes at most three bytes, so most texts fit without being encoded.
    if (text.length * 3 <= maxBytes) return text;
    const { read } = new TextEncoder().encodeInto(text, new Uint8Array(maxBytes));
    return text.slice(0, read);
}
