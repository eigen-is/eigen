import type { ZipWriteEntry } from '../../lib/core/zip';
import { MAX_DECOMPRESSED_BYTES, writeZip } from '../../lib/core/zip';
import type { DeckOptions, ReadDeck } from '../../lib/import/slides/deck';
import { readOdp } from '../../lib/import/slides/odp/from-odp';
import { XMLNS } from './odf';

// Presentations built part by part, as another program or a hostile hand would. The built slide is 960 by 540 pt, so a point in a file is 2 px on the frame.

export const ODP_TYPE = 'application/vnd.oasis.opendocument.presentation';

export type OdpParts = {
    // The shapes of the only page, or what office:presentation holds as it is.
    shapes?: string;
    pages?: string;
    // The automatic styles of content.xml.
    automatic?: string;
    // The common styles, the automatic styles and the master pages of styles.xml.
    common?: string;
    masterAutomatic?: string;
    masters?: string;
    size?: string;
    manifest?: string;
    files?: ZipWriteEntry[];
};

export const page = (shapes: string, attributes = '') =>
    `<draw:page draw:master-page-name="M" ${attributes}>${shapes}</draw:page>`;
export const masterPage = (shapes: string, attributes = '') =>
    `<style:master-page style:name="M" style:page-layout-name="PM" ${attributes}>${shapes}</style:master-page>`;

export function buildOdp({
    shapes = '',
    pages = page(shapes),
    automatic = '',
    common = '',
    masterAutomatic = '',
    masters = masterPage(''),
    size = 'fo:page-width="960pt" fo:page-height="540pt"',
    manifest = '',
    files = [],
}: OdpParts): Buffer {
    const layout = `<style:page-layout style:name="PM"><style:page-layout-properties ${size}/></style:page-layout>`;
    return Buffer.from(
        writeZip([
            { name: 'mimetype', data: ODP_TYPE, store: true },
            {
                name: 'content.xml',
                data: `<office:document-content${XMLNS}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:presentation>${pages}</office:presentation></office:body></office:document-content>`,
            },
            {
                name: 'styles.xml',
                data: `<office:document-styles${XMLNS}><office:styles>${common}</office:styles><office:automatic-styles>${layout}${masterAutomatic}</office:automatic-styles><office:master-styles>${masters}</office:master-styles></office:document-styles>`,
            },
            { name: 'META-INF/manifest.xml', data: `<manifest:manifest${XMLNS}>${manifest}</manifest:manifest>` },
            ...files,
        ]),
    );
}

export function readParts(parts: OdpParts, deck?: DeckOptions['deck']): ReadDeck {
    return readOdp(buildOdp(parts), { maxMediaBytes: MAX_DECOMPRESSED_BYTES, deck });
}

export const graphic = (name: string, properties: string) =>
    `<style:style style:name="${name}" style:family="graphic"><style:graphic-properties ${properties}/></style:style>`;

export const at = (x: number, y: number, width: number, height: number) =>
    `svg:x="${x}pt" svg:y="${y}pt" svg:width="${width}pt" svg:height="${height}pt"`;

export const p = (text: string, attributes = '') => `<text:p ${attributes}>${text}</text:p>`;
