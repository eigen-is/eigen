// One-shot document-transform process: acknowledges one request, asks for the media an export's document names, sends
// one response, and is killed by the runner. Operation dispatch stays a closed switch over the request union, so nothing
// from the message can select a module or path. Format-specific modules load via dynamic import, so a doc preview never
// evaluates the sheet engine and a deck export never loads lowlight.

import { isSafeFileName } from '@workspace/lib/validation';
import type * as Y from 'yjs';
import { ApiError } from '../../core/errors';
import { MAX_PREVIEW_BODY_BYTES } from '../../preview/preview-marker';
import { sanitizeMedia } from '../media';
import { peakRss } from './peak-rss';
import type {
    BytesPreviewJob,
    BytesTransformJob,
    ChildAck,
    ChildMediaRequest,
    ChildRequestEnvelope,
    ChildResponseEnvelope,
    CollabPreviewJob,
    CollabTransformJob,
    DocumentTransformResponse,
    ExportMedia,
    ExportMediaLoader,
    ExportTransformJob,
    ExportTransformResult,
    ImportTransformJob,
    ParentMediaReply,
    PreviewResult,
    TextBodyJob,
    TransformResult,
    TransformWarning,
} from './protocol';
import { toTransferableBuffer, toTransferableText, toTransformError } from './protocol';

async function renderPreview(
    request: CollabPreviewJob,
    doc: Y.Doc,
): Promise<PreviewResult & { warnings: TransformWarning[] }> {
    switch (request.documentType) {
        case 'eigensheets': {
            const { renderEigensheetsPreviewBody } = await import('../../preview/eigensheets-render');
            return renderEigensheetsPreviewBody(doc, request.mediaUrls);
        }
        case 'eigendoc': {
            const { renderEigendocPreviewBody } = await import('../../preview/eigendoc-render');
            return renderEigendocPreviewBody(doc, request.mediaUrls);
        }
        case 'eigenslides': {
            const { renderEigenslidesPreviewBody } = await import('../../preview/eigenslides-render');
            return renderEigenslidesPreviewBody(doc, request.mediaUrls);
        }
        case 'eigenvector': {
            const { renderEigenvectorPreviewBody } = await import('../../preview/eigenvector-render');
            return renderEigenvectorPreviewBody(doc, request.mediaUrls);
        }
        case 'eigenstickies': {
            const { renderEigenstickiesPreviewBody } = await import('../../preview/eigenstickies-render');
            return renderEigenstickiesPreviewBody(doc, request.mediaUrls);
        }
    }
}

async function renderExport(
    request: ExportTransformJob,
    doc: Y.Doc,
    loadMedia: ExportMediaLoader,
): Promise<ExportTransformResult & { warnings: TransformWarning[] }> {
    switch (request.documentType) {
        case 'eigensheets': {
            const { renderEigensheetsExport } = await import('../../export/sheets/transform');
            return renderEigensheetsExport(doc, request.format, request.title, loadMedia);
        }
        case 'eigendoc': {
            const { renderEigendocExport } = await import('../../export/doc/transform');
            return renderEigendocExport(doc, request.format, request.title, loadMedia, request.publicOrigin);
        }
        case 'eigenslides': {
            const { renderEigenslidesExport } = await import('../../export/slides/transform');
            return renderEigenslidesExport(doc, request.format, request.title, loadMedia);
        }
        case 'eigenvector': {
            const { renderEigenvectorExport } = await import('../../export/vector/transform');
            return renderEigenvectorExport(doc, request.title, loadMedia);
        }
    }
}

// The media reply the runner sends once the main thread has prepared what the renderer named.
let onMediaReply: ((media: ExportMedia[]) => void) | undefined;

// More names than a media folder holds in practice; a forged document's flood stays a bounded message.
const MAX_MEDIA_NAMES = 10_000;

// A document that names no media asks for none, so its export costs no round trip. A name no media file can carry (a
// path, a control character) is document data a peer wrote, and never leaves.
function mediaLoader(jobId: number): ExportMediaLoader {
    return async (names) => {
        const mediaNames = [...names].filter(isSafeFileName).slice(0, MAX_MEDIA_NAMES);
        if (mediaNames.length === 0) return [];
        const media = await new Promise<ExportMedia[]>((resolve) => {
            onMediaReply = resolve;
            const ask: ChildMediaRequest = { jobId, mediaNames };
            process.send?.(ask);
        });
        return sanitizeMedia(media);
    };
}

async function runImport(
    request: ImportTransformJob & { data: ArrayBuffer },
    deadlineAt: number,
): Promise<DocumentTransformResponse> {
    switch (request.sourceFormat) {
        case 'xlsx':
        case 'ods': {
            const { importSheetsBook, insertSheetsBatch } = await import('../../import/sheets/transform');
            const { warnings, ...result } =
                'workbook' in request
                    ? insertSheetsBatch(request.data, request)
                    : importSheetsBook(request.data, request, deadlineAt);
            return { ok: true, result, warnings };
        }
        case 'docx':
        case 'odt': {
            const { importToEigendocUpdate } = await import('../../import/doc/transform');
            const { warnings, ...result } = importToEigendocUpdate(request.data, request);
            return { ok: true, result, warnings };
        }
        case 'pptx':
        case 'odp': {
            const { importToSlidesUpdate } = await import('../../import/slides/transform');
            const { warnings, ...result } = importToSlidesUpdate(request.data, request);
            return { ok: true, result, warnings };
        }
    }
}

// The bytes-sourced kinds read what they were handed: an upload to import, or the .vcf, .eml or .ics a
// preview serves as a typed payload. Closed over the kind like every other dispatch here.
async function runBytesRequest(
    request: BytesTransformJob & { data: ArrayBuffer },
    deadlineAt: number,
): Promise<DocumentTransformResponse> {
    switch (request.kind) {
        case 'import':
            return runImport(request, deadlineAt);
        case 'preview':
            // The preview result carries a string, so the payload rides back as the JSON the route serves.
            return { ok: true, result: { body: await buildBytesPreviewJson(request) }, warnings: [] };
    }
}

async function buildBytesPreviewJson(request: BytesPreviewJob & { data: ArrayBuffer }): Promise<string> {
    switch (request.documentType) {
        case 'vcard': {
            const { buildVCardPreviewPayload } = await import('../../preview/vcard-preview');
            return JSON.stringify(buildVCardPreviewPayload(request.data));
        }
        case 'eml': {
            const { buildEmlPreviewPayload } = await import('../../preview/eml-preview');
            return JSON.stringify(buildEmlPreviewPayload(request.data));
        }
        case 'ics': {
            const { buildIcsPreviewPayload } = await import('../../preview/ics-preview');
            return JSON.stringify(buildIcsPreviewPayload(request.data));
        }
    }
}

async function renderTextBody(request: TextBodyJob): Promise<string> {
    switch (request.documentType) {
        case 'code': {
            const { renderCodePreviewBody } = await import('../../preview/code-render');
            return renderCodePreviewBody(request.text, request.fileName);
        }
        case 'markdown': {
            const { renderMarkdownPreviewBody } = await import('../../preview/markdown-render');
            return renderMarkdownPreviewBody(request.text);
        }
    }
}

// The document-sourced kinds dispatch off one materialized doc, so the skipped-blob warning is appended once by the
// caller rather than in every arm.
async function renderCollabRequest(
    request: CollabTransformJob,
    doc: Y.Doc,
    loadMedia: ExportMediaLoader,
): Promise<{ result: TransformResult; warnings: TransformWarning[] }> {
    switch (request.kind) {
        case 'preview': {
            const { warnings, ...result } = await renderPreview(request, doc);
            return { result, warnings };
        }
        case 'export': {
            const { warnings, ...result } = await renderExport(request, doc, loadMedia);
            return { result, warnings };
        }
        case 'extract-text': {
            const { extractCollabText } = await import('../../search/extract-render');
            const { text, warnings } = await extractCollabText(request.documentType, doc);
            return { result: { text }, warnings };
        }
        case 'collab-state': {
            const { encodeCollabState } = await import('../collab-state');
            const state = await encodeCollabState(request.documentType, doc);
            return { result: { data: toTransferableBuffer(state) }, warnings: [] };
        }
    }
}

async function handleRequest({ jobId, request, deadlineAt }: ChildRequestEnvelope): Promise<DocumentTransformResponse> {
    // A bytes-sourced job carries its own input, so it has no document to materialize.
    if ('data' in request) return runBytesRequest(request, deadlineAt);
    // So do a fold and a restore, whose states the main thread read from the live document and from the version.
    if (request.kind === 'compact') {
        const { compactBook } = await import('../sheets');
        const fold = compactBook(request.snapshot, request.entries, deadlineAt);
        // A state no book loads from fails the run, so nothing is written over it.
        if (typeof fold === 'string') throw new Error(`eigensheets: no workbook loads (${fold})`);
        return { ok: true, result: { ...fold, snapshot: toTransferableText(fold.snapshot) }, warnings: [] };
    }
    if (request.kind === 'restore') {
        const { replaceBook } = await import('../sheets');
        const book = replaceBook(request.current, request.snapshot, request.entries, deadlineAt);
        if (typeof book === 'string') {
            throw new ApiError(409, `This version holds no workbook that opens (${book}) and cannot be restored`);
        }
        return { ok: true, result: { snapshot: toTransferableText(book.snapshot) }, warnings: [] };
    }

    if (request.kind === 'mail-body') {
        const { sanitizeForReader } = await import('../../mail/mail-sanitize');
        return { ok: true, result: { html: sanitizeForReader(request.html) }, warnings: [] };
    }

    if (request.kind === 'text-body') {
        const body = await renderTextBody(request);
        // Colored markup can be many times its text, and the main thread copies and stores it.
        if (Buffer.byteLength(body) > MAX_PREVIEW_BODY_BYTES) throw new Error('The rendered text is too large');
        return { ok: true, result: { body }, warnings: [] };
    }

    // Every other kind reads a stored document, so materialization is shared.
    const { materializeYjsState } = await import('../../collab/yjs-loader');
    const { doc, blobsSkipped } = materializeYjsState(request.source, undefined, 'transform-process');
    // A blob a references job can't read may hold a name, and a missed name would let a sweep delete a part in use,
    // so such a blob fails the job instead of being skipped.
    if (request.kind === 'references') {
        if (blobsSkipped > 0) throw new Error(`${request.documentType}: ${blobsSkipped} unreadable Yjs blobs`);
        const { documentReferences } = await import('../references');
        const references = documentReferences(request.documentType, doc);
        return { ok: true, result: { references }, warnings: [] };
    }

    const { result, warnings } = await renderCollabRequest(request, doc, mediaLoader(jobId));
    if (blobsSkipped > 0) warnings.push({ code: 'corrupt-blobs-skipped', count: blobsSkipped });
    return { ok: true, result, warnings };
}

// The runner can name the kind its children serve. One cleaning builds the sanitizer's DOM, most of what a first one costs.
async function preloadMailBody(): Promise<void> {
    const { sanitizeForReader } = await import('../../mail/mail-sanitize');
    sanitizeForReader('<p>ready</p>');
}

const preloaded = process.argv[2] === 'mail-body' ? preloadMailBody() : undefined;

process.on('message', async (message: ChildRequestEnvelope | ParentMediaReply) => {
    if ('media' in message) {
        onMediaReply?.(message.media);
        return;
    }
    const { jobId } = message;
    // A slow start is the server's, so the job is taken only after it.
    await preloaded;
    const ack: ChildAck = { jobId, ack: true };
    process.send?.(ack);
    const startedAt = performance.now();
    // Never an exit after the send: it would drop the reply. The runner kills the child once it has it.
    const reply = (response: DocumentTransformResponse) => {
        const envelope: ChildResponseEnvelope = {
            jobId,
            response,
            transformMs: performance.now() - startedAt,
            peakRssBytes: peakRss(),
        };
        process.send?.(envelope);
    };
    // The send serializes the result, which can fail too, out of memory included: it is answered like any throw.
    try {
        reply(await handleRequest(message));
    } catch (err) {
        reply({ ok: false, error: toTransformError(err) });
    }
});

// A parent that died first leaves no one to kill the child.
process.on('disconnect', () => process.exit(0));
