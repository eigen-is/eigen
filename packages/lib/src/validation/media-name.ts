// The name a picture gets before it is uploaded into a document's media folder, so the document can store it at once.
// It is the person's own file name with a mark of its own, such as `photo~mjq2x8k1-1a2b3c4d.png`: when it was made, and
// eight random characters. No other file has that name, so the server stores it as it is. A download takes the mark off.

import { fitName } from './text';

// How long a picture that isn't there yet counts as on its way. A tab closed during its upload leaves one that never
// comes.
const UPLOAD_WAIT_MS = 60 * 60_000;

// The time is base 36, which has eight characters until 2059.
const MARK = /~([0-9a-z]{8})-[0-9a-f]{8}(?=\.[^.]*$|$)/;

// What an upload would change: the server makes some characters an underscore, and a form escapes others in a file name.
const CHANGED_BY_UPLOAD = /[/\\"]|\p{Cc}|%(?=22|0A|0D)/gu;

export function newMediaName(fileName: string): string {
    const name = originalMediaName(fileName).replace(CHANGED_BY_UPLOAD, '_').normalize('NFC');
    // A leading dot starts a dotfile, not an extension.
    const dot = name.lastIndexOf('.');
    const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    return fitName(stem, `~${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}${extension}`);
}

export function originalMediaName(name: string): string {
    return name.replace(MARK, '');
}

// Also whether it began less than `within` ago.
export function mayStillUpload(name: string, within = UPLOAD_WAIT_MS): boolean {
    const madeAt = MARK.exec(name)?.[1];
    return madeAt !== undefined && Date.now() - Number.parseInt(madeAt, 36) < within;
}
