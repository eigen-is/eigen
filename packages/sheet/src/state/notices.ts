// The words for an edit that is refused or lost, most by the key the engine gives its reason under. The Session shows
// them as a notice, and a writer that sees a refusal coming, such as a paste past the grid's end, says the same words.
// What an edit made during a wait is told, such as while a sort runs, stands beside that wait in the Session.

import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import type { Notice } from '../engine/book/log';

// What the person is told of a notice of the worker, or of an edit too large for the log.
export const NOTICES: Record<Notice, string> = {
    'edit-lost': "Someone else's edit came first, so one of your edits could not be kept.",
    'no-undo': 'This edit is too large to undo.',
    'step-too-large': 'This step is too large to undo or redo.',
    'undo-lost': "This spreadsheet was replaced or edited by someone else, so this can't be undone anymore.",
    'redo-lost': "This spreadsheet was replaced or edited by someone else, so this can't be redone anymore.",
    'too-large': 'This edit is too large.',
};

// Why a grid whose person may write takes no edit yet.
export const LOADING = 'The sheet is still loading.';

// Why an image is not copied or cut, most often as it still uploads.
export const NO_FILE = 'This image has no file to copy yet.';

// Why a text is typed nowhere whose cell was deleted, or came under a cut-paste or a merge, while it was typed.
export const CELL_GONE =
    'The cell you were typing in is gone. Copy your text, then clear it and press Enter, or press Escape.';

// Why the workbook refused the tab's own edit, as the person is told.
export const REFUSED: Record<RefusalKey, string> = {
    'too-many-cells': 'This edit would give the spreadsheet more cells than Eigen can hold.',
    'too-many-formats': 'This edit would give the spreadsheet more cell formatting than Eigen can hold.',
    'too-much-text': 'This edit would give the spreadsheet more text than Eigen can hold.',
    'too-many-records':
        'This edit would put more merged cells, rules, comments, images or charts on one sheet than Eigen can hold.',
    'too-many-sheets': 'This edit would give the spreadsheet more sheets than Eigen can hold.',
    'grid-end': 'This edit would push cells past the last row or column.',
    'key-too-long': 'This edit holds a text that is too long.',
    'merge-overlap': 'This edit would make merged cells overlap.',
    'merge-cut': 'This edit would cut merged cells in two.',
    'id-in-use': 'This edit could not be made. Try it again.',
    'last-sheet': 'A spreadsheet needs one sheet that is shown.',
    unreadable: 'This edit could not be made.',
};
