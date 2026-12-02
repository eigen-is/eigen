// The xlsx import's step in the transform process. A replace or a convert makes the file's sheets a whole book through
// the replacement a restore takes: loaded, computed while the job has time, encoded one generation past the book it
// replaces. An insert makes them the one batch that adds the tabs to the open workbook, landed on a load of that
// workbook first, so every reader lands it. A book past a limit is refused with a message for the limit, and the
// pictures come back beside it for the main thread to write.

import { readEntry } from '@workspace/lib/sheets';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import { MAX_BATCH_JSON } from '@workspace/lib/sheets/limits';
import type { SheetOp } from '@workspace/lib/sheets/ops';
import { readBatch } from '@workspace/lib/sheets/ops-validate';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { Refusal } from '@workspace/lib/sheets/refusal';
import { generateKeyBetween } from '@workspace/lib/vector';
import { applyOps, loadBook } from '@workspace/sheet/engine';
import { ApiError } from '../../core/errors';
import { replaceBook } from '../../document/sheets';
import type {
    SheetsImportJob,
    SheetsImportTransformResult,
    SheetsInsertJob,
    SheetsInsertTransformResult,
    TransformWarning,
} from '../../document/transform/protocol';
import { toTransferableMedia, toTransferableText } from '../../document/transform/protocol';
import { DAY_MS, EXCEL_EPOCH_MS } from '../../ooxml/spreadsheetml';
import { IMPORT_MESSAGES, TOO_MANY_CELLS, TOO_MUCH_TEXT } from '../messages';
import { readXlsx } from './from-xlsx';

// The content is not computed: the replacement computes what the job has time for, and only a formula this build
// can't evaluate keeps the value Excel cached. Its clock is the server's, in UTC, and its seed its own.
export function importXlsxBook(
    data: ArrayBuffer,
    job: SheetsImportJob,
    deadlineAt: number,
): SheetsImportTransformResult & { warnings: TransformWarning[] } {
    const { sheets, formulas, media, warnings } = readXlsx(new Uint8Array(data), {
        maxMediaBytes: job.maxMediaBytes,
        reserved: [],
        sheetId: (index) => `sheet-${index}`,
    });
    const now = (Date.now() - EXCEL_EPOCH_MS) / DAY_MS;
    const [seed] = crypto.getRandomValues(new Int32Array(1));
    const text = encodeBook({ g: 0, now, seed, computed: false, formulas, sheets });
    const book = replaceBook(job.current, text, [], deadlineAt);
    if (typeof book === 'string') throw refused(book);
    return { snapshotJson: toTransferableText(book.snapshot), images: toTransferableMedia(media), warnings };
}

// The tabs take fresh ids and names no tab of the workbook has, after its last tab, and the batch keeps the workbook's
// clock, as the insert is no edit of its cells.
export function insertXlsxBatch(
    data: ArrayBuffer,
    job: SheetsInsertJob,
): SheetsInsertTransformResult & { warnings: TransformWarning[] } {
    const { snapshot, entries } = job.workbook;
    const book = loadBook(snapshot, entries.values().map(readEntry));
    if (typeof book === 'string')
        throw new ApiError(409, 'This spreadsheet does not open, so nothing can be imported into it');
    const { g, now, seed, sheets: tabs } = book.content();
    const { sheets, formulas, media, warnings } = readXlsx(new Uint8Array(data), {
        maxMediaBytes: job.maxMediaBytes,
        reserved: tabs.map(({ fields }) => fields.name),
        sheetId: () => crypto.randomUUID(),
    });
    let order = tabs.reduce<string | null>(
        (last, { fields }) => (last && last > fields.order ? last : fields.order),
        null,
    );
    const add = sheets.map((sheet) => {
        order = generateKeyBetween(order, null);
        return { ...sheet, fields: { ...sheet.fields, order } };
    });
    const op: SheetOp = { kind: 'sheet', ...(formulas.length > 0 && { texts: formulas }), add };
    const text = JSON.stringify({ g, now, seed, ops: [op] });
    const batch = readBatch(text);
    if (!batch) {
        const { tooLarge, invalid } = IMPORT_MESSAGES.xlsx;
        throw text.length > MAX_BATCH_JSON ? new ApiError(413, tooLarge) : new ApiError(400, invalid);
    }
    // A batch the book refuses is skipped by every reader alike, so one that does not land here is refused now.
    try {
        applyOps(book, batch.ops);
    } catch (error) {
        if (error instanceof Refusal) throw refused(error.key);
        throw error;
    }
    return { batch: toTransferableText(text), images: toTransferableMedia(media), warnings };
}

// A file whose book is over a limit, or one the book's guard refuses, which no honest file is.
function refused(key: RefusalKey): ApiError {
    if (key === 'too-many-cells') return new ApiError(413, TOO_MANY_CELLS);
    if (key === 'too-much-text') return new ApiError(413, TOO_MUCH_TEXT);
    if (key === 'unreadable') return new ApiError(400, IMPORT_MESSAGES.xlsx.invalid);
    return new ApiError(413, IMPORT_MESSAGES.xlsx.tooLarge);
}
