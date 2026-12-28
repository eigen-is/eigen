import type { JSONContent } from '@tiptap/core';
import { ODT_MIME } from '@workspace/lib/constants/mime';
import type { ZipWriteEntry } from '../../lib/core/zip';
import { MAX_DECOMPRESSED_BYTES, writeZip } from '../../lib/core/zip';
import type { ReadDoc } from '../../lib/import/doc/blocks';
import { readOdt } from '../../lib/import/doc/odt/from-odt';
import type { OdfPrefix } from '../../lib/odf/odf';
import { namespaceDeclarations } from '../../lib/odf/odf';

// OpenDocument files built part by part, as another program or a hostile hand would, not by Eigen's own writer.

export const ODT_TYPE = ODT_MIME;

const PREFIXES: OdfPrefix[] = [
    'calcext',
    'chart',
    'config',
    'draw',
    'drawooo',
    'fo',
    'loext',
    'manifest',
    'number',
    'office',
    'presentation',
    'style',
    'svg',
    'table',
    'text',
    'xlink',
];
export const XMLNS = namespaceDeclarations(PREFIXES);

export const manifestPart = (entries: string) => `<manifest:manifest${XMLNS}>${entries}</manifest:manifest>`;

export const graphic = (name: string, properties: string) =>
    `<style:style style:name="${name}" style:family="graphic"><style:graphic-properties ${properties}/></style:style>`;

export type OdtParts = {
    // What office:text holds.
    body?: string;
    // The automatic styles of content.xml.
    automatic?: string;
    // The common styles of styles.xml.
    common?: string;
    // The page layouts and the styles of the headers, in the automatic styles of styles.xml.
    layouts?: string;
    masters?: string;
    // What office:settings holds.
    settings?: string;
    mimetype?: string | null;
    // The file entries of the manifest; null leaves the manifest out.
    manifest?: string | null;
    files?: ZipWriteEntry[];
};

export function contentPart(
    body: string,
    automatic = '',
    kind: 'text' | 'spreadsheet' | 'presentation' = 'text',
): string {
    return `<office:document-content${XMLNS}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:${kind}>${body}</office:${kind}></office:body></office:document-content>`;
}

export function stylesPart(common: string, layouts = '', masters = ''): string {
    return `<office:document-styles${XMLNS}><office:styles>${common}</office:styles><office:automatic-styles>${layouts}</office:automatic-styles><office:master-styles>${masters}</office:master-styles></office:document-styles>`;
}

export function buildOdt({
    body = '',
    automatic,
    common = '',
    layouts,
    masters,
    settings,
    mimetype = ODT_TYPE,
    manifest = '',
    files = [],
}: OdtParts): Buffer {
    return Buffer.from(
        writeZip([
            ...(mimetype === null ? [] : [{ name: 'mimetype', data: mimetype, store: true }]),
            { name: 'content.xml', data: contentPart(body, automatic) },
            { name: 'styles.xml', data: stylesPart(common, layouts, masters) },
            ...(settings === undefined
                ? []
                : [
                      {
                          name: 'settings.xml',
                          data: `<office:document-settings${XMLNS}><office:settings>${settings}</office:settings></office:document-settings>`,
                      },
                  ]),
            ...(manifest === null ? [] : [{ name: 'META-INF/manifest.xml', data: manifestPart(manifest) }]),
            ...files,
        ]),
    );
}

export function readParts(parts: OdtParts): ReadDoc {
    return readOdt(buildOdt(parts), { publicOrigin: 'https://eigen.test', maxMediaBytes: MAX_DECOMPRESSED_BYTES });
}

// A doc as one line that shows its nesting, its marks and the attributes an odt carries, such as `p[a b{b}]`.
export function shapeOf(node: JSONContent): string {
    const inner = (node.content ?? [])
        .map(shapeOf)
        .join(node.type === 'paragraph' || node.type === 'heading' ? '' : ' ');
    const attrs = node.attrs ?? {};
    switch (node.type) {
        case 'text':
            return (node.marks ?? []).reduceRight(
                (text, { type, attrs: mark }) =>
                    `${type === 'link' ? `a(${[mark?.['href'], mark?.['title']].filter(Boolean).join('|')})` : type[0]}{${text}}`,
                node.text ?? '',
            );
        case 'doc':
            return inner;
        case 'paragraph':
            return `p[${inner}]`;
        case 'heading':
            return `h${attrs['level']}[${inner}]`;
        case 'hardBreak':
            return '/';
        case 'footnote':
            return `(${inner})`;
        case 'blockquote':
            return `q[${inner}]`;
        case 'bulletList':
            return `ul[${inner}]`;
        case 'orderedList':
            return `ol${attrs['start'] === 1 ? '' : attrs['start']}${attrs['type'] ?? ''}[${inner}]`;
        case 'listItem':
            return `li[${inner}]`;
        case 'taskItem':
            return `${attrs['checked'] ? 'done' : 'open'}[${inner}]`;
        case 'table':
            return `table[${inner}]`;
        case 'tableRow':
            return `tr[${inner}]`;
        case 'tableHeader':
        case 'tableCell': {
            const spans =
                attrs['colspan'] === 1 && attrs['rowspan'] === 1 ? '' : `${attrs['colspan']}x${attrs['rowspan']}`;
            return `${node.type === 'tableHeader' ? 'th' : 'td'}${spans}[${inner}]`;
        }
        case 'figure': {
            const { layout, alignment, width, height, alt, caption } = attrs;
            const place = layout && layout !== 'block' ? layout : alignment;
            return `<${place} ${width ?? '?'}x${height ?? '?'}${alt ? ` ${alt}` : ''}${caption ? ` "${caption}"` : ''}>`;
        }
        default:
            return `${node.type}[${inner}]`;
    }
}

export const shapeOfParts = (parts: OdtParts): string => shapeOf(readParts(parts).doc.toJSON());
