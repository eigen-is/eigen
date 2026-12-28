// An OpenDocument file is a zip that names its own type, lists its files in a manifest and holds its text in
// content.xml and its named styles in styles.xml. An object in it, a chart or a formula, is a folder with parts of its
// own. openPackage opens an uploaded one for a format's reader and starts the work the read may do. It refuses an
// encrypted file and one of another type before it parses any content. writePackage writes the parts a format's writer
// made.

import { escapeXml } from '@workspace/lib/xml';
import { ApiError } from '../core/errors';
import { IMAGE_MIME_BY_EXTENSION } from '../core/image-types';
import type { XmlElement } from '../core/xml';
import type { PackageMessages, XmlPackage } from '../core/xml-package';
import { openXmlPackage, optional } from '../core/xml-package';
import type { ZipWriteEntry } from '../core/zip';
import { writeZip } from '../core/zip';
import type { OdfPrefix } from './odf';
import { namespaceDeclarations, odfAttr, odfChild, odfChildren, parseOdf, startOdfWork } from './odf';

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n';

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

// The objects a reader or a writer knows, by the type the manifest gives their folder.
const OBJECT_TYPES = {
    chart: 'application/vnd.oasis.opendocument.chart',
    formula: 'application/vnd.oasis.opendocument.formula',
} as const;

type ObjectKind = keyof typeof OBJECT_TYPES;

const OBJECT_KINDS: ReadonlyMap<string | undefined, ObjectKind> = new Map([
    [OBJECT_TYPES.chart, 'chart'],
    [OBJECT_TYPES.formula, 'formula'],
]);

// An object's parts, each undefined where it is missing or damaged.
export type OdfObject = {
    kind: ObjectKind;
    content(): XmlElement | undefined;
    styles(): XmlElement | undefined;
};

export type OdfPackage = XmlPackage & {
    // The object a draw:object links. None for one of a kind OBJECT_TYPES lacks, or outside the package. A link inside an
    // object counts from that object, so none is followed deeper.
    object(href: string | undefined): OdfObject | undefined;
};

// `work` is the most the read may do, in the units odfWork counts.
export function openPackage(bytes: Uint8Array, mimetype: string, messages: PackageMessages, work: number): OdfPackage {
    startOdfWork(work, messages.tooLarge);
    const pkg = openXmlPackage(bytes, parseOdf, messages.tooLarge);
    const manifest = optional(() => pkg.part('META-INF/manifest.xml'));
    const entries = manifest ? odfChildren(manifest, 'manifest:file-entry') : [];
    if (
        pkg.zip.entry('encrypted-package') ||
        // A password on the macros alone leaves the document readable.
        entries.some(
            (entry) =>
                odfAttr(entry, 'manifest:full-path') === 'content.xml' &&
                odfChild(entry, 'manifest:encryption-data') !== undefined,
        )
    )
        throw new ApiError(400, messages.passwordProtected);
    const actual = DOCUMENT_KINDS.get(declaredType(pkg, entries)?.replace(/-template$/, '') ?? '');
    const expected = DOCUMENT_KINDS.get(mimetype);
    if (actual && actual !== expected) throw new ApiError(400, `This file is ${actual}, not ${expected}`);
    const kinds = new Map(
        entries.map((entry) => [
            folderOf(odfAttr(entry, 'manifest:full-path')),
            OBJECT_KINDS.get(odfAttr(entry, 'manifest:media-type')),
        ]),
    );
    const object = (href: string | undefined): OdfObject | undefined => {
        const folder = folderOf(href);
        const kind = folder && kinds.get(folder);
        if (!kind) return undefined;
        const part = (name: string) => optional(() => pkg.part(`${folder}/${name}`));
        return { kind, content: () => part('content.xml'), styles: () => part('styles.xml') };
    };
    return { ...pkg, object };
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

function folderOf(href: string | undefined): string | undefined {
    return packagePath(href)?.replace(/\/$/, '');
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

// Excel and PowerPoint for the web leave out an object without a styles.xml, though it has nothing to say.
const OBJECT_STYLES = odfRoot('document-styles', ['office'], '<office:styles/>');

// The entries of one object: its folder, which the manifest gives the object's type, its content and its styles.
const OBJECT_ENTRIES = 3;

// Adds an object to `files`, which holds the package's objects alone, and returns the draw:object that shows it.
export function addObject(files: OdfPackageFile[], kind: ObjectKind, content: string): string {
    const folder = `Object ${files.length / OBJECT_ENTRIES + 1}`;
    files.push(
        { name: `${folder}/`, data: '', type: OBJECT_TYPES[kind] },
        { name: `${folder}/content.xml`, data: `${XML_DECLARATION}${content}`, type: 'text/xml' },
        { name: `${folder}/styles.xml`, data: `${XML_DECLARATION}${OBJECT_STYLES}`, type: 'text/xml' },
    );
    return `<draw:object xlink:href="./${folder}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>`;
}

// Settings by name: a value, or others in a list or by names of the file's own, such as a sheet's.
export type Settings = { [name: string]: boolean | number | string | Settings[] | ReadonlyMap<string, Settings> };

type OdfFile = {
    mimetype: string;
    title: string;
    // Whole, or in pieces for a document too large to hold.
    content: ZipWriteEntry['data'];
    styles: string;
    // LibreOffice's compatibility settings by name, where its own default would draw the file another way.
    settings: Settings;
    // How a program shows the file when it opens it, by LibreOffice's names.
    view?: Settings;
    files: OdfPackageFile[];
};

export function writePackage({ mimetype, title, content, styles, settings, view = {}, files }: OdfFile): Uint8Array {
    const parts: [path: string, xml: ZipWriteEntry['data']][] = [
        ['content.xml', content],
        ['styles.xml', styles],
        ['meta.xml', metaXml(title)],
        ['settings.xml', settingsXml({ 'ooo:view-settings': view, 'ooo:configuration-settings': settings })],
    ];
    const entry = (path: string, type: string, version = '') =>
        `<manifest:file-entry manifest:full-path="${escapeXml(path)}"${version} manifest:media-type="${type}"/>`;
    const version = ` manifest:version="${ODF_VERSION}"`;
    const entries = [
        entry('/', mimetype, version),
        ...parts.map(([path]) => entry(path, 'text/xml')),
        ...files.map(({ name, type }) =>
            entry(name, type ?? IMAGE_MIME_BY_EXTENSION.get(name.slice(name.lastIndexOf('.') + 1)) ?? ''),
        ),
    ];
    const manifest = `<manifest:manifest${namespaceDeclarations(['manifest'])}${version}>${entries.join('')}</manifest:manifest>`;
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
    yield XML_DECLARATION;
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

// The schema takes no empty set.
function settingsXml(sets: Record<string, Settings>): string {
    const items = Object.entries(sets).flatMap(([name, settings]) =>
        Object.keys(settings).length === 0
            ? []
            : `<config:config-item-set config:name="${name}">${itemsXml(settings)}</config:config-item-set>`,
    );
    const xml = items.length === 0 ? '' : `<office:settings>${items.join('')}</office:settings>`;
    return odfRoot('document-settings', ['office', 'config', 'ooo'], xml);
}

function itemsXml(settings: Settings): string {
    const entry = (held: Settings, name = '') =>
        `<config:config-item-map-entry${name}>${itemsXml(held)}</config:config-item-map-entry>`;
    const items = Object.entries(settings).map(([key, value]) => {
        const name = ` config:name="${key}"`;
        if (value instanceof Map) {
            const entries = [...value].map(([own, held]) => entry(held, ` config:name="${escapeXml(own)}"`));
            return `<config:config-item-map-named${name}>${entries.join('')}</config:config-item-map-named>`;
        }
        if (Array.isArray(value)) {
            const entries = value.map((held) => entry(held));
            return `<config:config-item-map-indexed${name}>${entries.join('')}</config:config-item-map-indexed>`;
        }
        // LibreOffice takes a short where it asks for an int, and nothing longer than a short for a mode.
        const type = typeof value === 'number' ? (value <= MAX_SHORT ? 'short' : 'int') : typeof value;
        return `<config:config-item${name} config:type="${type}">${escapeXml(String(value))}</config:config-item>`;
    });
    return items.join('');
}

const MAX_SHORT = 32_767;
