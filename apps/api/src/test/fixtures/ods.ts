// Spreadsheets built part by part, as another program or a hostile hand would write them, and the ods export as the
// transform calls it.

import { ODS_MIME } from '@workspace/lib/constants/mime';
import type { Book } from '@workspace/sheet/engine';
import type { ZipWriteEntry } from '../../lib/core/zip';
import { openZip, writeZip } from '../../lib/core/zip';
import type { TransformWarning } from '../../lib/document/transform/protocol';
import { lossCounter } from '../../lib/document/transform/protocol';
import type { PackageMedia } from '../../lib/export/export-image';
import { writeOds } from '../../lib/export/sheets/ods/to-ods';
import { readOds } from '../../lib/import/sheets/ods/from-ods';
import type { OdfPrefix } from '../../lib/odf/odf';
import { namespaceDeclarations } from '../../lib/odf/odf';
import { importedBook } from './imported-sheets';

const PREFIXES: OdfPrefix[] = [
    'calcext',
    'draw',
    'fo',
    'manifest',
    'number',
    'office',
    'style',
    'svg',
    'table',
    'text',
    'xlink',
];
const XMLNS = namespaceDeclarations(PREFIXES);

export type OdsParts = {
    // What office:spreadsheet holds.
    body?: string;
    // The automatic styles of content.xml.
    automatic?: string;
    // The common styles of styles.xml.
    common?: string;
    // The whole of content.xml, in place of the two above.
    content?: string;
    mimetype?: string;
    files?: ZipWriteEntry[];
};

export function contentXml(body: string, automatic = ''): string {
    return `<?xml version="1.0" encoding="UTF-8"?><office:document-content${XMLNS}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:spreadsheet>${body}</office:spreadsheet></office:body></office:document-content>`;
}

export function buildOds({ body = '', automatic, common = '', content, mimetype, files = [] }: OdsParts): Buffer {
    return Buffer.from(
        writeZip([
            { name: 'mimetype', data: mimetype ?? ODS_MIME, store: true },
            { name: 'content.xml', data: content ?? contentXml(body, automatic) },
            {
                name: 'styles.xml',
                data: `<office:document-styles${XMLNS}><office:styles>${common}</office:styles></office:document-styles>`,
            },
            ...files,
        ]),
    );
}

export const readParts = (parts: OdsParts) => importedBook(buildOds(parts), readOds);

export function table(content: string, name = 'Sheet', attributes = ''): string {
    return `<table:table table:name="${name}"${attributes}>${content}</table:table>`;
}

export function row(cells: string, attributes = ''): string {
    return `<table:table-row${attributes && ` ${attributes}`}>${cells}</table:table-row>`;
}

// A cell with a text paragraph, and one with nothing in it when the text is empty.
export function cell(attributes = '', text = ''): string {
    return `<table:table-cell${attributes && ` ${attributes}`}>${text && `<text:p>${text}</text:p>`}</table:table-cell>`;
}

export const float = (value: number | string, attributes = '') =>
    cell(`office:value-type="float" office:value="${value}"${attributes && ` ${attributes}`}`, String(value));

export const words = (text: string, attributes = '') =>
    cell(`office:value-type="string"${attributes && ` ${attributes}`}`, text);

export const cellStyle = (name: string, properties: string, attributes = '') =>
    `<style:style style:name="${name}" style:family="table-cell"${attributes && ` ${attributes}`}>${properties}</style:style>`;

export const filled = (name: string, color: string) =>
    cellStyle(name, `<style:table-cell-properties fo:background-color="${color}"/>`);

export function exportOds(book: Book, media: PackageMedia[] = []): { bytes: Uint8Array; warnings: TransformWarning[] } {
    const losses = lossCounter();
    const bytes = writeOds(book, { title: '', media, lost: losses.lost });
    return { bytes, warnings: losses.warnings() };
}

// The content part the export writes for a book.
export function writtenContent(book: Book): string {
    const data = openZip(exportOds(book).bytes).read('content.xml');
    if (!data) throw new Error('no content.xml');
    return new TextDecoder().decode(data);
}
