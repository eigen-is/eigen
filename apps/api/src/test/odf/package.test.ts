import { describe, expect, spyOn, test } from 'bun:test';
import { ODT_MIME } from '@workspace/lib/constants/mime';
import { openZip, writeZip } from '../../lib/core/zip';
import { odfAttr, odfChild } from '../../lib/odf/odf';
import type { OdfPackageFile } from '../../lib/odf/package';
import { addObject, odfRoot, openPackage, packagePath, writePackage } from '../../lib/odf/package';
import { buildOdt } from '../fixtures/odf';
import { refusal } from '../fixtures/refusal';

const MESSAGES = { passwordProtected: 'It has a password', tooLarge: 'It is too large' };
const SPREADSHEET = 'application/vnd.oasis.opendocument.spreadsheet';
const CHART = 'application/vnd.oasis.opendocument.chart';
const NOT_A_TEXT = 'This file is an OpenDocument spreadsheet, not an OpenDocument text document';
const typed = (type: string) => `<manifest:file-entry manifest:full-path="/" manifest:media-type="${type}"/>`;
const ENCRYPTED =
    '<manifest:file-entry manifest:full-path="content.xml"><manifest:encryption-data/></manifest:file-entry>';

const open = (bytes: Uint8Array, work = 10_000) => openPackage(bytes, ODT_MIME, MESSAGES, work);

describe('opening a file', () => {
    test.each([
        ['a text document', buildOdt({})],
        ['a template of one', buildOdt({ mimetype: `${ODT_MIME}-template` })],
        ['one whose type ends in a line break', buildOdt({ mimetype: `${ODT_MIME}\n` })],
        ['one with no mimetype file', buildOdt({ mimetype: null, manifest: typed(ODT_MIME) })],
        ['one that names no type at all', buildOdt({ mimetype: null, manifest: null })],
        [
            'one whose macros alone have a password',
            buildOdt({
                manifest:
                    '<manifest:file-entry manifest:full-path="Basic/Standard/a.xml"><manifest:encryption-data/></manifest:file-entry>',
            }),
        ],
    ])('%s opens', (_name, bytes) => {
        expect(refusal(() => open(bytes))).toBeUndefined();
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
        expect(refusal(() => open(bytes))).toEqual([400, message]);
    });

    test('a damaged manifest leaves the document readable', () => {
        const bytes = writeZip([
            { name: 'mimetype', data: ODT_MIME },
            { name: 'META-INF/manifest.xml', data: '<broken' },
        ]);
        expect(refusal(() => open(bytes))).toBeUndefined();
    });
});

test('a part with an element of far more attributes than any real one has is refused', () => {
    const contentOf = (count: number) => {
        const attributes = Array.from({ length: count }, (_, index) => ` draw:a${index}=""`).join('');
        return open(buildOdt({ body: `<draw:marker${attributes}/>` })).part('content.xml');
    };
    expect(contentOf(128)?.local).toBe('document-content');
    expect(() => contentOf(129)).toThrow('Too many attributes');
});

test('a read has the work it was opened with, its manifest counted', () => {
    const manifest = '<manifest:file-entry manifest:full-path="a"/>'.repeat(1000);
    expect(open(buildOdt({ manifest })).part('content.xml')?.local).toBe('document-content');
    expect(() => open(buildOdt({ manifest }), 1000)).toThrow(MESSAGES.tooLarge);
    // The next read starts anew.
    const body = open(buildOdt({ body: '<text:p/>'.repeat(20) }), 50).part('content.xml');
    expect(body && odfChild(body, 'office:body')?.local).toBe('body');
    expect(() => {
        for (let i = 0; i < 100; i++) body && odfChild(body, 'office:body');
    }).toThrow(MESSAGES.tooLarge);
});

describe('an object in a file', () => {
    const entry = (path: string, type: string) =>
        `<manifest:file-entry manifest:full-path="${path}" manifest:media-type="${type}"/>`;
    const fileOf = (manifest: string, content = '<a/>') =>
        open(buildOdt({ manifest, files: [{ name: 'Object 1/content.xml', data: content }] }));

    test.each(['./Object 1', 'Object 1', 'Object 1/'])('is known by the type its folder has: %p', (href) => {
        const object = fileOf(entry('Object 1/', CHART)).object(href);
        expect(object?.kind).toBe('chart');
        expect(object?.content()?.local).toBe('a');
        // One without the part, as an older program writes it.
        expect(object?.styles()).toBeUndefined();
    });

    test('is parsed once however many frames show it, and a damaged one tried once', () => {
        for (const content of ['<a/>', '<a']) {
            const pkg = fileOf(entry('Object 1/', CHART), content);
            const read = spyOn(pkg.zip, 'read');
            const [first, second] = [1, 2].map(() => pkg.object('Object 1')?.content());
            expect(first).toBe(second);
            expect(read).toHaveBeenCalledTimes(1);
        }
    });

    test.each([
        '../Object 1',
        '/Object 1',
        'https://eigen.test/Object 1',
        'file:///Object 1',
        'Object 2',
        '',
        undefined,
    ])('is none for a link that leaves the file or names no chart: %p', (href) => {
        const outside = ['../Object 1/', '/Object 1/', 'https://eigen.test/Object 1/', 'file:///Object 1/'];
        const manifest = outside.map((path) => entry(path, CHART)).join('') + entry('Object 2/', ODT_MIME);
        expect(fileOf(manifest).object(href)).toBeUndefined();
    });

    test('is written as a numbered folder with its entries, and opens again', () => {
        const files: OdfPackageFile[] = [];
        const shown = ['<a/>', '<b/>'].map((content) => addObject(files, 'chart', content));
        const hrefs = shown.map((object) => object.match(/xlink:href="([^"]*)"/)?.[1]);
        const bytes = writePackage({
            mimetype: ODT_MIME,
            title: '',
            content: odfRoot('document-content', ['office'], ''),
            styles: odfRoot('document-styles', ['office'], ''),
            settings: {},
            files,
        });
        const objects = hrefs.map((href) => open(bytes).object(href));
        expect(objects.map((object) => object?.content()?.local)).toEqual(['a', 'b']);
        expect(objects.map((object) => object?.styles()?.local)).toEqual(['document-styles', 'document-styles']);
    });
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
        mimetype: ODT_MIME,
        title: 'Q&A',
        content: () => [odfRoot('document-content', ['office'], '<office:body/>')],
        styles: odfRoot('document-styles', ['office'], ''),
        settings: { AddParaTableSpacing: false, PrinterIndependentLayout: 'high-resolution' },
        view: { InBrowseMode: true },
        files: [
            { name: 'Pictures/a.png', data: new Uint8Array([1]), store: true },
            { name: 'Object 1/', data: '', type: CHART },
        ],
    });
    // The type stands at a fixed offset, uncompressed, where file and mail programs look for it.
    expect(Buffer.from(bytes.subarray(30, 38 + ODT_MIME.length)).toString('latin1')).toBe(`mimetype${ODT_MIME}`);
    expect(refusal(() => open(bytes))).toBeUndefined();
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
    expect(text('settings.xml')).toContain(
        '<config:config-item-set config:name="ooo:view-settings"><config:config-item config:name="InBrowseMode" config:type="boolean">true</config:config-item></config:config-item-set>',
    );
    const root = open(bytes).part('content.xml');
    expect(root && odfAttr(root, 'office:version')).toBe('1.3');
    expect(root && odfChild(root, 'office:body')?.children).toEqual([]);
});

test('the settings of a view hold others, in a list or by a name of the file’s own', () => {
    const bytes = writePackage({
        mimetype: ODT_MIME,
        title: '',
        content: () => [odfRoot('document-content', ['office'], '')],
        styles: odfRoot('document-styles', ['office'], ''),
        settings: {},
        view: { Views: [{ Tables: new Map([['Q&A', { HorizontalSplitMode: 2, VerticalSplitPosition: 40_000 }]]) }] },
        files: [],
    });
    expect(new TextDecoder().decode(openZip(bytes).read('settings.xml'))).toContain(
        '<office:settings><config:config-item-set config:name="ooo:view-settings"><config:config-item-map-indexed config:name="Views"><config:config-item-map-entry><config:config-item-map-named config:name="Tables"><config:config-item-map-entry config:name="Q&amp;A"><config:config-item config:name="HorizontalSplitMode" config:type="short">2</config:config-item><config:config-item config:name="VerticalSplitPosition" config:type="int">40000</config:config-item></config:config-item-map-entry></config:config-item-map-named></config:config-item-map-entry></config:config-item-map-indexed></config:config-item-set></office:settings>',
    );
});

// The schema allows no empty set of settings.
test('a file that states no settings gets none', () => {
    const bytes = writePackage({
        mimetype: ODT_MIME,
        title: '',
        content: () => [odfRoot('document-content', ['office'], '')],
        styles: odfRoot('document-styles', ['office'], ''),
        settings: {},
        files: [],
    });
    expect(open(bytes).part('settings.xml')?.children).toEqual([]);
});
