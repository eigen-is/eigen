import { describe, expect, test } from 'bun:test';
import { ApiError } from '../../lib/core/errors';
import { openZip, writeZip } from '../../lib/core/zip';
import { odfAttr, odfChild } from '../../lib/odf/odf';
import { odfRoot, openPackage, packagePath, writePackage } from '../../lib/odf/package';
import { buildOdt, ODT_TYPE } from '../fixtures/odf';

const MESSAGES = { passwordProtected: 'It has a password', tooLarge: 'It is too large' };
const SPREADSHEET = 'application/vnd.oasis.opendocument.spreadsheet';
const CHART = 'application/vnd.oasis.opendocument.chart';
const NOT_A_TEXT = 'This file is an OpenDocument spreadsheet, not an OpenDocument text document';
const typed = (type: string) => `<manifest:file-entry manifest:full-path="/" manifest:media-type="${type}"/>`;
const ENCRYPTED =
    '<manifest:file-entry manifest:full-path="content.xml"><manifest:encryption-data/></manifest:file-entry>';

function refusal(bytes: Uint8Array): [number, string] | undefined {
    try {
        openPackage(bytes, ODT_TYPE, MESSAGES);
    } catch (error) {
        if (error instanceof ApiError) return [error.status, error.message];
        throw error;
    }
    return undefined;
}

describe('opening a file', () => {
    test.each([
        ['a text document', buildOdt({})],
        ['a template of one', buildOdt({ mimetype: `${ODT_TYPE}-template` })],
        ['one whose type ends in a line break', buildOdt({ mimetype: `${ODT_TYPE}\n` })],
        ['one with no mimetype file', buildOdt({ mimetype: null, manifest: typed(ODT_TYPE) })],
        ['one that names no type at all', buildOdt({ mimetype: null, manifest: null })],
    ])('%s opens', (_name, bytes) => {
        expect(refusal(bytes)).toBeUndefined();
    });

    test.each([
        ['a spreadsheet', buildOdt({ mimetype: SPREADSHEET }), NOT_A_TEXT],
        ['a template of one', buildOdt({ mimetype: `${SPREADSHEET}-template` }), NOT_A_TEXT],
        ['one only the manifest calls so', buildOdt({ mimetype: null, manifest: typed(SPREADSHEET) }), NOT_A_TEXT],
        ['an encrypted file', buildOdt({ manifest: ENCRYPTED }), MESSAGES.passwordProtected],
        [
            'an encrypted spreadsheet',
            buildOdt({ mimetype: SPREADSHEET, manifest: ENCRYPTED }),
            MESSAGES.passwordProtected,
        ],
        [
            'a file encrypted as one entry',
            buildOdt({ files: [{ name: 'encrypted-package', data: 'x' }] }),
            MESSAGES.passwordProtected,
        ],
    ])('%s is refused in words that say so', (_name, bytes, message) => {
        expect(refusal(bytes)).toEqual([400, message]);
    });

    test('a damaged manifest leaves the document readable', () => {
        const bytes = writeZip([
            { name: 'mimetype', data: ODT_TYPE },
            { name: 'META-INF/manifest.xml', data: '<broken' },
        ]);
        expect(refusal(bytes)).toBeUndefined();
    });
});

test('a part with an element of more attributes than any real one has is refused before anything looks into it', () => {
    const marker = (count: number) =>
        `<draw:marker ${Array.from({ length: count }, (_, i) => `draw:a${i}=""`).join(' ')}/>`;
    const contentOf = (count: number) =>
        openPackage(buildOdt({ body: marker(count) }), ODT_TYPE, MESSAGES).part('content.xml');
    expect(contentOf(256)?.local).toBe('document-content');
    expect(() => contentOf(257)).toThrow('Too many attributes');
});

test.each([
    ['Pictures/a.png', 'Pictures/a.png'],
    ['./ObjectReplacements/Object 1', 'ObjectReplacements/Object 1'],
    ['', undefined],
    [undefined, undefined],
    ['/etc/passwd', undefined],
    ['../a.png', undefined],
    ['Pictures/../../a.png', undefined],
    ['http://example.com/a.png', undefined],
    ['file:///etc/passwd', undefined],
])('a link to %p names the file %p', (href, path) => {
    expect(packagePath(href)).toBe(path);
});

test('a written file names its type first, lists its files and opens again', () => {
    const bytes = writePackage({
        mimetype: ODT_TYPE,
        title: 'Q&A',
        content: () => [odfRoot('document-content', ['office'], '<office:body/>')],
        styles: odfRoot('document-styles', ['office'], ''),
        settings: { AddParaTableSpacing: false, PrinterIndependentLayout: 'high-resolution' },
        files: [
            { name: 'Pictures/a.png', data: new Uint8Array([1]), store: true },
            { name: 'Object 1/', data: '', type: CHART },
        ],
    });
    // The type stands at a fixed offset, uncompressed, where file and mail programs look for it.
    expect(Buffer.from(bytes.subarray(30, 38 + ODT_TYPE.length)).toString('latin1')).toBe(`mimetype${ODT_TYPE}`);
    expect(refusal(bytes)).toBeUndefined();
    const text = (name: string) => new TextDecoder().decode(openZip(bytes).read(name));
    expect(text('META-INF/manifest.xml')).toContain(
        '<manifest:file-entry manifest:full-path="Pictures/a.png" manifest:media-type="image/png"/>',
    );
    expect(text('META-INF/manifest.xml')).toContain(
        `<manifest:file-entry manifest:full-path="Object 1/" manifest:media-type="${CHART}"/>`,
    );
    expect(text('meta.xml')).toContain('<dc:title>Q&amp;A</dc:title>');
    expect(text('settings.xml')).toContain(
        '<config:config-item config:name="AddParaTableSpacing" config:type="boolean">false</config:config-item><config:config-item config:name="PrinterIndependentLayout" config:type="string">high-resolution</config:config-item>',
    );
    const root = openPackage(bytes, ODT_TYPE, MESSAGES).part('content.xml');
    expect(root && odfAttr(root, 'office:version')).toBe('1.3');
    expect(root && odfChild(root, 'office:body')?.children).toEqual([]);
});

// The schema allows no empty set of settings.
test('a file that states no settings gets none', () => {
    const bytes = writePackage({
        mimetype: ODT_TYPE,
        title: '',
        content: () => [odfRoot('document-content', ['office'], '')],
        styles: odfRoot('document-styles', ['office'], ''),
        settings: {},
        files: [],
    });
    expect(openPackage(bytes, ODT_TYPE, MESSAGES).part('settings.xml')?.children).toEqual([]);
});
