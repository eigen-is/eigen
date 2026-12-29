// How content moves between Drive files and documents: which office file converts to which document type, what an
// import of a file into a document takes and answers, what a convert answers, the body of a copy, and the labels and
// summary header of an export. Routes such as convert and copy read them, and so do the file menus and file actions
// that call those routes.

import type { DrivePath, EigenDocType, ExportFormat } from './drive';
import { EIGEN_DOC_TYPE_INFO } from './drive';

// What the convert route turns an office file into: the formats each target reads, by a file's extension alone, and the
// type of the document it makes. No two targets read one format. The file action offers a convert by the same extension
// the route refuses on.
export const CONVERT_SOURCES = {
    eigensheets: { formats: ['xlsx', 'ods'], type: 'sheets' },
    eigendoc: { formats: ['docx', 'odt'], type: 'doc' },
    eigenslides: { formats: ['pptx', 'odp'], type: 'slides' },
} as const satisfies Record<string, { formats: readonly string[]; type: EigenDocType }>;
export type ConvertTarget = keyof typeof CONVERT_SOURCES;
export type ImportFormat<T extends ConvertTarget = ConvertTarget> = (typeof CONVERT_SOURCES)[T]['formats'][number];

export function isConvertTarget(t: string): t is ConvertTarget {
    return Object.hasOwn(CONVERT_SOURCES, t);
}

// The one of the target's formats the file's name ends in.
export function convertSourceFormat(name: string, target: ConvertTarget): ImportFormat | undefined {
    const lowerName = name.toLowerCase();
    return CONVERT_SOURCES[target].formats.find((format) => lowerName.endsWith(`.${format}`));
}

export function isConvertSource(name: string, target: ConvertTarget): boolean {
    return convertSourceFormat(name, target) !== undefined;
}

export function wrongFormatMessage(target: ConvertTarget, action: 'converted to' | 'imported into'): string {
    const { formats, type } = CONVERT_SOURCES[target];
    const extensions = formats.map((format) => `.${format}`).join(' and ');
    return `Only ${extensions} files can be ${action} ${EIGEN_DOC_TYPE_INFO[type].labelPlural}`;
}

// What an import answers: `summary` counts what did not come over or was accepted, such as a table or a tracked change,
// or is null when there is nothing to say.
export type ImportResult = { success: true; summary: string | null };

// What a convert answers: the document it made, and the summary an import gives.
export type ConvertResult = { path: DrivePath; summary: string | null };

// An export answers with the file alone, so what the file left out rides in this header beside it, percent-encoded,
// for the toast after a download or a print. A file that lost nothing has no such header.
export const EXPORT_SUMMARY_HEADER = 'Eigen-Export-Summary';

// How long the toast of an import or an export that lost something shows: its sentence can run to twenty words, which
// take longer to read than a toast's usual 4 seconds.
export const LOSS_TOAST_MS = 10_000;

// File › Import… puts the file beside what the document holds, such as slides after `afterFrameId`, or in its place
// after saving a version. A doc is only ever replaced: the file's page setup and headers can't sit beside the doc's.
export type ImportMode = 'insert' | 'replace';
export type DocumentImportOptions = { mode: ImportMode; afterFrameId?: string };
// An upload is bytes without a name, so it says its format. A Drive pick's is read from the name the server holds.
export type DocumentUploadOptions = DocumentImportOptions & { format: ImportFormat };

export const EXPORT_FORMAT_LABELS: Record<ExportFormat, string> = {
    docx: 'Microsoft Word (.docx)',
    odt: 'OpenDocument Text (.odt)',
    xlsx: 'Microsoft Excel (.xlsx)',
    ods: 'OpenDocument Spreadsheet (.ods)',
    pptx: 'Microsoft PowerPoint (.pptx)',
    odp: 'OpenDocument Presentation (.odp)',
    pdf: 'PDF (.pdf)',
    html: 'Web page (.html)',
};

// The Drive file an import-from-drive request names, and nothing about where it lands. Every format posts this one
// body, so the hooks and routes can't drift apart; importFromDriveSchema mirrors it.
export type DriveImportSource = { sourceOwnerId: string; sourceMountId: string; sourcePathId: string };

// The folder a copy of Drive items goes into, as the copy route takes it beside the ids. The server names each copy.
export type DriveCopyDestination = {
    targetOwnerId: string;
    targetMountId: string;
    targetParentId: string;
};
