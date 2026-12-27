// Checks the live state a browser tab publishes on a document, such as who it is and where its cursor stands, before
// the server passes it on to the other tabs. The others draw it with editor code that takes its shape for granted, and
// in a doc an error there loses edits. CollabDocument asks it for each state in an awareness frame. A field an editor
// starts to read without a check of its own gets its rule here, under the document types that publish it.

import { isHexColor } from '@workspace/lib/constants/colors';
import { isRecord } from '@workspace/lib/guards';
import type { DrivePathType } from '@workspace/lib/types/drive';
import { DRIVE_TYPE_DOC, DRIVE_TYPE_SLIDES, DRIVE_TYPE_STICKIES, DRIVE_TYPE_VECTOR } from '@workspace/lib/types/drive';
import { isStringList } from '@workspace/lib/validation';

// A field that is missing or null passes, as a tab publishes its fields one by one and clears its cursor with null. So
// does a field without a rule.
export function isAwarenessState(state: unknown, type: DrivePathType, userId: string): boolean {
    if (!isRecord(state)) return false;
    const { user, cursor, selection } = state;
    if (user != null && !isIdentityOf(user, userId)) return false;
    switch (type) {
        case DRIVE_TYPE_DOC:
            return cursor == null || isTextCursor(cursor);
        case DRIVE_TYPE_SLIDES:
        case DRIVE_TYPE_VECTOR:
            return (cursor == null || isPoint(cursor)) && (selection == null || isIdList(selection));
        case DRIVE_TYPE_STICKIES:
            return selection == null || isIdList(selection);
        default:
            // The sheet grid reads each field for its type itself.
            return true;
    }
}

// A tab may publish its own user only. The display name is its choice. The others put the color in a style as it is.
function isIdentityOf(user: unknown, userId: string): boolean {
    if (!isRecord(user) || user['userId'] !== userId) return false;
    const { name, color } = user;
    return (
        (name == null || typeof name === 'string') &&
        (color == null || (typeof color === 'string' && isHexColor(color, [6])))
    );
}

function isTextCursor(cursor: unknown): boolean {
    return isRecord(cursor) && isYjsPosition(cursor['anchor']) && isYjsPosition(cursor['head']);
}

// A Y.RelativePosition as JSON. Y.createRelativePositionFromJSON is no check: it takes a bad id, and Yjs throws only
// when it looks that id up in a document.
function isYjsPosition(position: unknown): boolean {
    if (!isRecord(position)) return false;
    const { type, tname, item, assoc } = position;
    return (
        (type != null || tname != null || item != null) &&
        (type == null || isYjsId(type)) &&
        (tname == null || typeof tname === 'string') &&
        (item == null || isYjsId(item)) &&
        (assoc == null || typeof assoc === 'number')
    );
}

function isYjsId(id: unknown): boolean {
    return isRecord(id) && isCount(id['client']) && isCount(id['clock']);
}

function isCount(value: unknown): boolean {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isPoint(point: unknown): boolean {
    return isRecord(point) && Number.isFinite(point['x']) && Number.isFinite(point['y']);
}

// An id listed twice is refused too: a canvas keys each ring it draws by its id, and React can leave the second ring of
// a key behind, so a peer could fill the page.
function isIdList(ids: unknown): boolean {
    return isStringList(ids) && new Set(ids).size === ids.length;
}
