// The one main-thread path every document transform takes. It admits the job, logs its warnings and maps its failures,
// and for a job that reads a stored document it captures the compressed Yjs blobs first. A caller adds only its job
// fields and what it does with the result. There is no main-thread fallback. A runner 503 and a controlled document
// error keep their status. An import out of memory is a file too large, and so is an export or a search extract that
// ran out of memory or time. A mail's HTML that can't be cleaned is no HTML, and a text file that can't be rendered no
// body. Any other failure throws.

import type { DrivePath } from '@workspace/lib/types/drive';
import type { YjsStatePayload } from '../../collab/yjs-loader';
import { ApiError } from '../../core/errors';
import { IMPORT_MESSAGES } from '../../import/messages';
import type { Mount } from '../../mount';
import type { DocumentReferences } from '../references';
import { captureCollabSource } from './collab-source';
import type {
    BytesPreviewJob,
    CollabPreviewJob,
    CollabStateJob,
    DocImportJob,
    DocImportResult,
    DocumentTransformRequest,
    ExportTransformJob,
    ExtractTextJob,
    MailBodyJob,
    PreviewResult,
    ReferencesJob,
    SheetsImportJob,
    SheetsInsertJob,
    SheetsState,
    SlidesImportJob,
    SlidesImportTransformResult,
    TextBodyJob,
    TransformError,
    TransformMedia,
    TransformResultFor,
    TransformWarning,
} from './protocol';
import type { DocumentTransformRunner, RunOptions, TransformPriority } from './runner';
import {
    BUSY_MESSAGE,
    documentTransformRunner,
    mailTransformRunner,
    TOO_LARGE_TO_EXPORT,
    TRANSFORM_LIMITS,
    textTransformRunner,
} from './runner';

// What a caller still decides, since the limits belong to the job kind and the capture is timed here. `prepMs` is the
// time the caller spent preparing media on the main thread, which the job's log line shows.
type TransformOptions = Omit<RunOptions, 'priority' | 'deadlineMs' | 'admissionCostMs' | 'captureMs'> & {
    priority?: TransformPriority;
};

const TOO_LARGE_TO_INDEX = 'Document too large to index';

// The failures the same input repeats: a job past its memory or its deadline. A crash may be the install, not the input.
function repeatsForSameInput(code: TransformError['code']): boolean {
    return code === 'out-of-memory' || code === 'timeout';
}

// Every other failure, with its code, whether the same input would fail again, so a caller can stop rerunning it, and
// whether the child ended before it took the job.
export class TransformFailedError extends Error {
    public readonly code: TransformError['code'];
    public readonly repeats: boolean;
    public readonly beforeAck: boolean;

    public constructor({ code, beforeAck = false }: TransformError, message: string) {
        super(message);
        this.code = code;
        this.repeats = repeatsForSameInput(code);
        this.beforeAck = beforeAck;
    }
}

function runnerFor(kind: DocumentTransformRequest['kind']): DocumentTransformRunner {
    if (kind === 'mail-body') return mailTransformRunner;
    if (kind === 'text-body') return textTransformRunner;
    return documentTransformRunner;
}

async function runTransformRequest<R extends DocumentTransformRequest>(
    request: R,
    opts: TransformOptions & { captureMs?: number },
): Promise<{ result: TransformResultFor<R>; warnings: TransformWarning[] }> {
    const { priority = 'foreground', ...rest } = opts;
    const limits = TRANSFORM_LIMITS[request.kind];
    // The caller's preparation counts against the deadline, so a job has one deadline end to end. A job whose
    // preparation spent it all times out at once.
    const runner = runnerFor(request.kind);
    const response = await runner.run(request, {
        ...rest,
        ...limits,
        deadlineMs: limits.deadlineMs - (rest.prepMs ?? 0),
        priority,
    });
    if (!response.ok) {
        if (response.error.status) throw new ApiError(response.error.status, response.error.message);
        if (response.error.code === 'out-of-memory' && request.kind === 'import') {
            throw new ApiError(413, IMPORT_MESSAGES[request.sourceFormat].tooLarge);
        }
        if (repeatsForSameInput(response.error.code)) {
            // The search extract indexes it as nothing rather than running out, or timing out, again on every drain.
            if (request.kind === 'extract-text') throw new ApiError(413, TOO_LARGE_TO_INDEX);
            if (request.kind === 'export') throw new ApiError(413, TOO_LARGE_TO_EXPORT);
        }
        const what =
            request.kind === 'import' ? `${request.sourceFormat} import` : `${request.documentType} ${request.kind}`;
        throw new TransformFailedError(
            response.error,
            `${what} transform failed (${response.error.code}): ${response.error.message}`,
        );
    }
    for (const warning of response.warnings) surfaceWarning(warning);
    // The runner settles every kind of job through one wide response, and the child answers each kind with its own
    // result. This cast is the one place that mapping is crossed, so every caller reads its field with no cast.
    return { result: response.result as TransformResultFor<R>, warnings: response.warnings };
}

// `toRequest` completes the caller's own job with the captured source. The request keeps its kind, so the result
// narrows with it.
async function runDocumentTransform<R extends DocumentTransformRequest>(
    mount: Mount,
    drivePath: DrivePath,
    opts: TransformOptions,
    toRequest: (source: YjsStatePayload) => R,
): Promise<{ result: TransformResultFor<R>; warnings: TransformWarning[] }> {
    // A job the runner won't admit is refused before the capture, so it never pays for a full read of the blobs.
    const priority = opts.priority ?? 'foreground';
    documentTransformRunner.assertAdmissible(priority);

    const captureStart = performance.now();
    const source = await captureCollabSource(mount, drivePath);
    return runTransformRequest(toRequest(source), {
        ...opts,
        priority,
        captureMs: performance.now() - captureStart,
    });
}

// Only a failed recalc is logged here. The child already logs every skipped blob, and the runner logs each warning
// code with the job. After a failed recalc, a read serves the replayed values.
function surfaceWarning(warning: TransformWarning): void {
    if (warning.code === 'recalc-failed')
        console.warn('[sheets] server recalc failed, serving replayed values:', warning.message);
}

// These return a job's text, such as a preview body or the text to index, or its bytes, such as an export or a reader's
// whole document. An export keeps its warnings, for the summary it answers with.
export async function runTransformToPreview(
    mount: Mount,
    drivePath: DrivePath,
    job: CollabPreviewJob,
    opts: TransformOptions,
): Promise<PreviewResult> {
    const { result } = await runDocumentTransform(mount, drivePath, opts, (source) => ({ ...job, source }));
    return result;
}

export async function runTransformToExtractedText(
    mount: Mount,
    drivePath: DrivePath,
    job: ExtractTextJob,
    opts: TransformOptions,
): Promise<string> {
    const { result } = await runDocumentTransform(mount, drivePath, opts, (source) => ({ ...job, source }));
    return result.text;
}

export async function runTransformToBytes(
    mount: Mount,
    drivePath: DrivePath,
    job: ExportTransformJob,
    opts: TransformOptions,
): Promise<{ data: Buffer; zoom?: number; warnings: TransformWarning[] }> {
    const { result, warnings } = await runDocumentTransform(mount, drivePath, opts, (source) => ({ ...job, source }));
    return { data: Buffer.from(result.data), zoom: result.zoom, warnings };
}

export async function runTransformToCollabState(
    mount: Mount,
    drivePath: DrivePath,
    job: CollabStateJob,
    opts: TransformOptions,
): Promise<Buffer> {
    const { result } = await runDocumentTransform(mount, drivePath, opts, (source) => ({ ...job, source }));
    return Buffer.from(result.data);
}

// Like runDocumentTransform, but the input is the file itself, read from the Mount after admission. It returns null
// when the file is gone, so the caller serves no preview rather than an empty one.
export async function runFileTransformToText(
    mount: Mount,
    drivePath: DrivePath,
    job: BytesPreviewJob,
    opts: TransformOptions,
): Promise<string | null> {
    const priority = opts.priority ?? 'foreground';
    documentTransformRunner.assertAdmissible(priority);

    const captureStart = performance.now();
    const bytes = await mount.readBytes(drivePath.id);
    if (!bytes) return null;

    return runBytesTransformToText(job, bytes, {
        ...opts,
        priority,
        captureMs: performance.now() - captureStart,
    });
}

// The same job with the bytes already in hand, for a mail part, which has no Mount to read them from.
export async function runBytesTransformToText(
    job: BytesPreviewJob,
    data: ArrayBuffer,
    opts: TransformOptions & { captureMs?: number },
): Promise<string> {
    const { result } = await runTransformRequest({ ...job, data }, opts);
    return result.body;
}

// An import returns what the caller commits, with its media and warnings: a workbook as snapshot text the main thread
// never parses, or for an insert the log entry of the batch that adds its tabs.
export type SheetsImportSnapshot = { snapshotJson: string; images: TransformMedia[]; warnings: TransformWarning[] };
export type SheetsInsertBatch = { batch: string; images: TransformMedia[]; warnings: TransformWarning[] };

export async function runImportToSnapshotJson(
    job: SheetsImportJob,
    data: ArrayBuffer,
    opts: TransformOptions,
): Promise<SheetsImportSnapshot> {
    const { result, warnings } = await runTransformRequest({ ...job, data }, opts);
    return { snapshotJson: new TextDecoder().decode(result.snapshotJson), images: result.images, warnings };
}

// The open workbook's state, its snapshot and its log's entries, crosses with the file.
export async function runInsertToSheetsBatch(
    job: Omit<SheetsInsertJob, 'workbook'>,
    workbook: { snapshot: string | undefined; entries: readonly unknown[] },
    data: ArrayBuffer,
    opts: TransformOptions,
): Promise<SheetsInsertBatch> {
    const request = { ...job, workbook: sheetsState(workbook.snapshot, workbook.entries), data };
    const { result, warnings } = await runTransformRequest(request, opts);
    return { batch: new TextDecoder().decode(result.batch), images: result.images, warnings };
}

export async function runImportToDocumentUpdate(
    job: DocImportJob,
    data: ArrayBuffer,
    opts: TransformOptions,
): Promise<DocImportResult> {
    const { result, warnings } = await runTransformRequest({ ...job, data }, opts);
    return { ...result, warnings };
}

export async function runImportToSlidesUpdate(
    job: SlidesImportJob,
    data: ArrayBuffer,
    opts: TransformOptions,
): Promise<SlidesImportTransformResult & { warnings: TransformWarning[] }> {
    const { result, warnings } = await runTransformRequest({ ...job, data }, opts);
    return { ...result, warnings };
}

// A workbook's log folded into its snapshot, as many of its first entries as the fold takes in its time. The signal
// ends the job queued or running, so the caller bounds the whole wait with it.
export async function runSheetsCompaction(
    snapshot: string | undefined,
    entries: readonly unknown[],
    signal: AbortSignal,
): Promise<{ snapshot: string; folded: number }> {
    const { result } = await runTransformRequest(
        { kind: 'compact', documentType: 'eigensheets', ...sheetsState(snapshot, entries) },
        { priority: 'background', signal },
    );
    return { ...result, snapshot: new TextDecoder().decode(result.snapshot) };
}

// The snapshot text of the book that replaces a workbook whose snapshot is `current` with a saved version's state. A
// version no book loads from is a 409.
export async function runSheetsRestore(
    current: string | undefined,
    snapshot: string | undefined,
    entries: readonly unknown[],
): Promise<string> {
    const { result } = await runTransformRequest(
        { kind: 'restore', documentType: 'eigensheets', current, ...sheetsState(snapshot, entries) },
        {},
    );
    return new TextDecoder().decode(result.snapshot);
}

// A workbook's state as it crosses to the child. A peer can store anything as a log entry, and only a text is a batch,
// so any other entry crosses as null and keeps its place.
function sheetsState(snapshot: string | undefined, entries: readonly unknown[]): SheetsState {
    return { snapshot, entries: entries.map((entry) => (typeof entry === 'string' ? entry : null)) };
}

// The parts one document's state names.
export async function runDocumentReferences(
    document: Omit<ReferencesJob, 'kind'>,
    opts: TransformOptions,
): Promise<DocumentReferences> {
    const { result } = await runTransformRequest({ kind: 'references', ...document }, opts);
    return result.references;
}

// A message's HTML cleaned for the reader, or null, so the message reads as its plain text.
export async function runMailBody(html: string, signal: AbortSignal | undefined): Promise<string | null> {
    const result = await runOrPlainText({ kind: 'mail-body', documentType: 'mail', html }, { signal });
    return result?.html ?? null;
}

// A code or Markdown file's preview body, or null, so the file shows as its plain text.
export async function runTextBody(job: Omit<TextBodyJob, 'kind'>, opts: TransformOptions): Promise<string | null> {
    const result = await runOrPlainText({ kind: 'text-body', ...job }, opts);
    return result?.body ?? null;
}

// Null when the job takes too much time or memory or breaks, as its caller has the plain text to show. A runner that is
// full or closing, or a child that never took the job, is a 503, as the next try can still do it.
async function runOrPlainText<R extends MailBodyJob | TextBodyJob>(
    request: R,
    opts: TransformOptions,
): Promise<TransformResultFor<R> | null> {
    try {
        return (await runTransformRequest(request, opts)).result;
    } catch (err) {
        if (!(err instanceof TransformFailedError)) throw err;
        if (err.beforeAck || err.code === 'canceled' || err.code === 'shutdown') throw new ApiError(503, BUSY_MESSAGE);
        console.warn('[transform] shown as plain text:', err.message);
        return null;
    }
}
