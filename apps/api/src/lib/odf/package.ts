// An OpenDocument file is a zip that names its own type, lists its files in a manifest and holds its text in
// content.xml and its named styles in styles.xml. openPackage opens an uploaded one for a format's reader, refusing an
// encrypted file and one of another type before it parses any content. writePackage writes the parts a format's writer
// made, with the files every OpenDocument file carries.

import { escapeXml } from '@workspace/lib/xml';
import { ApiError } from '../core/errors';
import { IMAGE_MIME_BY_EXTENSION } from '../core/image-types';
import type { XmlElement } from '../core/xml';
import { parseXml } from '../core/xml';
import type { XmlPackage } from '../core/xml-package';
import { openXmlPackage, optional } from '../core/xml-package';
import type { ZipWriteEntry } from '../core/zip';
import { writeZip } from '../core/zip';
import type { OdfPrefix } from './odf';
import { namespaceDeclarations, odfAttr, odfChild, odfChildren } from './odf';

// The version of the standard whose features the writers use, and whose schema their files meet.
const ODF_VERSION = '1.3';

// What a file of another type is called in its refusal.
const DOCUMENT_KINDS: ReadonlyMap<string, string> = new Map([
    ['application/vnd.oasis.opendocument.text', 'an OpenDocument text document'],
    ['application/vnd.oasis.opendocument.spreadsheet', 'an OpenDocument spreadsheet'],
    ['application/vnd.oasis.opendocument.presentation', 'an OpenDocument presentation'],
    ['application/vnd.oasis.opendocument.graphics', 'an OpenDocument drawing'],
    ['application/vnd.oasis.opendocument.formula', 'an OpenDocument formula'],
]);

// Longer than any type's name.
const MAX_MIMETYPE_BYTES = 256;

// The format's words for an encrypted file, which name the application that removes the password, and for one past the
// budget.
type PackageMessages = { passwordProtected: string; tooLarge: string };

export function openPackage(bytes: Uint8Array, mimetype: string, messages: PackageMessages): XmlPackage {
    const pkg = openXmlPackage(bytes, parseXml, messages.tooLarge);
    const manifest = optional(() => pkg.part('META-INF/manifest.xml'));
    const entries = manifest ? odfChildren(manifest, 'manifest:file-entry') : [];
    if (
        pkg.zip.entry('encrypted-package') ||
        entries.some((entry) => odfChild(entry, 'manifest:encryption-data') !== undefined)
    )
        throw new ApiError(400, messages.passwordProtected);
    const actual = DOCUMENT_KINDS.get(declaredType(pkg, entries)?.replace(/-template$/, '') ?? '');
    const expected = DOCUMENT_KINDS.get(mimetype);
    if (actual && actual !== expected) throw new ApiError(400, `This file is ${actual}, not ${expected}`);
    return pkg;
}

// The type its mimetype file gives, or the manifest where that file is missing.
function declaredType(pkg: XmlPackage, entries: XmlElement[]): string | undefined {
    const size = pkg.zip.entry('mimetype')?.size ?? 0;
    const data = size <= MAX_MIMETYPE_BYTES ? pkg.readMedia('mimetype') : undefined;
    if (data) return new TextDecoder().decode(data).trim();
    const root = entries.find((entry) => odfAttr(entry, 'manifest:full-path') === '/');
    return root && odfAttr(root, 'manifest:media-type');
}

// The file inside the package a link names. A link that leaves the package names none.
export function packagePath(href: string | undefined): string | undefined {
    const path = href?.replace(/^\.\//, '');
    return !path || path.startsWith('/') || path.includes(':') || path.split('/').includes('..') ? undefined : path;
}

// A part's root element, such as document-content, with the prefixes its XML uses.
export function odfRoot(local: string, prefixes: readonly OdfPrefix[], xml: string): string {
    return `${odfRootStart(local, prefixes)}${xml}</office:${local}>`;
}

// The start tag alone, for a part written in pieces.
export function odfRootStart(local: string, prefixes: readonly OdfPrefix[]): string {
    return `<office:${local}${namespaceDeclarations(prefixes)} office:version="${ODF_VERSION}">`;
}

// A picture's type is known by its extension; any other file states its own.
export type OdfPackageFile = ZipWriteEntry & { type?: string };

export type OdfFile = {
    mimetype: string;
    title: string;
    // Whole, or in pieces for a document too large to hold.
    content: ZipWriteEntry['data'];
    styles: string;
    // LibreOffice's compatibility settings by name, where its own default would draw the file another way.
    settings: Record<string, boolean | string>;
    files: OdfPackageFile[];
};

export function writePackage({ mimetype, title, content, styles, settings, files }: OdfFile): Uint8Array {
    const parts: [path: string, xml: ZipWriteEntry['data']][] = [
        ['content.xml', content],
        ['styles.xml', styles],
        ['meta.xml', metaXml(title)],
        ['settings.xml', settingsXml(settings)],
    ];
    const listed = [
        ['/', mimetype],
        ...parts.map(([path]) => [path, 'text/xml']),
        ...files.map(({ name, type }) => [
            name,
            type ?? IMAGE_MIME_BY_EXTENSION.get(name.slice(name.lastIndexOf('.') + 1)) ?? '',
        ]),
    ];
    const entries = listed.map(([path = '', type = '']) => {
        const version = path === '/' ? ` manifest:version="${ODF_VERSION}"` : '';
        return `<manifest:file-entry manifest:full-path="${escapeXml(path)}"${version} manifest:media-type="${type}"/>`;
    });
    const manifest = `<manifest:manifest${namespaceDeclarations(['manifest'])} manifest:version="${ODF_VERSION}">${entries.join('')}</manifest:manifest>`;
    return writeZip([
        // First and stored, so that a program reads the type at a fixed place in the file.
        { name: 'mimetype', data: mimetype, store: true },
        ...[...parts, ['META-INF/manifest.xml', manifest] as const].map(([name, xml]) => ({
            name,
            data: () => withDeclaration(xml),
        })),
        ...files,
    ]);
}

function* withDeclaration(xml: ZipWriteEntry['data']): Generator<Uint8Array | string> {
    yield '<?xml version="1.0" encoding="UTF-8"?>\n';
    if (typeof xml === 'function') yield* xml();
    else yield xml;
}

function metaXml(title: string): string {
    return odfRoot(
        'document-meta',
        ['office', 'meta', 'dc'],
        `<office:meta><meta:generator>Eigen</meta:generator><dc:title>${escapeXml(title)}</dc:title></office:meta>`,
    );
}

function settingsXml(settings: Record<string, boolean | string>): string {
    const items = Object.entries(settings).map(
        ([name, value]) =>
            `<config:config-item config:name="${name}" config:type="${typeof value}">${value}</config:config-item>`,
    );
    // The schema takes no empty set.
    const set =
        items.length === 0
            ? ''
            : `<office:settings><config:config-item-set config:name="ooo:configuration-settings">${items.join('')}</config:config-item-set></office:settings>`;
    return odfRoot('document-settings', ['office', 'config', 'ooo'], set);
}
