// The control characters a line of text from outside may not hold, such as a file name, a header or a calendar uid,
// the rule for a name looked up in a folder, how long a stored name and a person's name may be, and how to cut text
// to a field's length. The patterns here refuse the C0 range.
// The C1 range is one a pattern opts into, such as the message of a restart notice. The ranges are strings, because a
// TypeBox pattern takes one and compiles it without the u flag.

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
export const MAX_NAME_BYTES = 255;

// The name with its suffix, such as ` (2).jpg`, its stem cut where the two would be longer than a name may be.
// encodeInto writes whole characters only, so a cut never splits one.
export function fitName(stem: string, suffix: string): string {
    const encoder = new TextEncoder();
    const room = Math.max(0, MAX_NAME_BYTES - encoder.encode(suffix).length);
    const { read } = encoder.encodeInto(stem, new Uint8Array(room));
    return `${stem.slice(0, read)}${suffix}`;
}

// A person's name on their account, however it comes: a form, an identity provider, a contact app or an update.
export const MEMBER_NAME_MAX = 100;

// Cut in UTF-16 units, as an input's maxLength and a route count them, for a value a form starts with or the server
// takes as given. The cut never leaves half of a surrogate pair, though it may split a letter from its accent.
export function fitLength(text: string, max: number): string {
    return text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
}

// A name as an account keeps it, trimmed after the cut too, so a cut between first and last name leaves no space.
export function fitMemberName(name: string): string {
    return fitLength(name.trim(), MEMBER_NAME_MAX).trim();
}
