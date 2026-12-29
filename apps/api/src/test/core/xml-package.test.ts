import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { ApiError } from '../../lib/core/errors';
import * as xml from '../../lib/core/xml';
import { parseXml, XmlError } from '../../lib/core/xml';
import { MAX_PACKAGE_XML_BYTES, MAX_PACKAGE_XML_TAGS, openXmlPackage, optional } from '../../lib/core/xml-package';
import { ZipError, ZipReader } from '../../lib/core/zip';
import { build, deflated } from '../fixtures/raw-zip';

const open = (files: Record<string, string>) =>
    openXmlPackage(
        build(Object.entries(files).map(([name, data]) => deflated(name, data))),
        (data) => xml.parseXml(data),
        'Too large',
    );

const thrown = (run: () => unknown): unknown => {
    try {
        run();
    } catch (error) {
        return error;
    }
    throw new Error('expected a throw');
};

const throwing = (error: Error) => () => {
    throw error;
};

describe('a part', () => {
    test('is parsed once, and a missing one is undefined', () => {
        const pkg = open({ 'a/b.xml': '<b/>' });
        expect(pkg.part('a/b.xml')?.local).toBe('b');
        expect(pkg.part('a/b.xml')).toBe(pkg.part('a/b.xml'));
        expect(pkg.part('a/missing.xml')).toBeUndefined();
    });

    test('that fails throws the same error to every reader, and parses no second time', () => {
        const pkg = open({ 'a/b.xml': '<b>' });
        const first = thrown(() => pkg.part('a/b.xml'));
        expect(first).toBeInstanceOf(XmlError);
        expect(thrown(() => pkg.part('a/b.xml'))).toBe(first);
    });
});

test('an optional read is undefined for damaged XML or a damaged entry, and a cap still refuses', () => {
    expect(optional(() => parseXml('<b>'))).toBeUndefined();
    expect(optional(throwing(new ZipError('bad-crc')))).toBeUndefined();
    expect(thrown(() => optional(throwing(new ZipError('too-large'))))).toBeInstanceOf(ZipError);
    expect(thrown(() => optional(throwing(new ApiError(413, 'Too large'))))).toBeInstanceOf(ApiError);
    expect(optional(() => 1)).toBe(1);
});

describe("a package's parse budget", () => {
    const spies: { mockRestore(): void }[] = [];
    afterEach(() => {
        for (const spy of spies) spy.mockRestore();
        spies.length = 0;
    });
    const comment = (bytes: number) => `<a><!--${'x'.repeat(bytes)}--></a>`;

    test('a part past the bytes left is 413 before it inflates', () => {
        const reads = spyOn(ZipReader.prototype, 'read');
        spies.push(reads);
        const half = MAX_PACKAGE_XML_BYTES / 2;
        const pkg = open({ 'a.xml': comment(half), 'b.xml': comment(half) });
        expect(pkg.part('a.xml')?.local).toBe('a');
        expect(thrown(() => pkg.part('b.xml'))).toMatchObject({ status: 413, message: 'Too large' });
        expect(reads.mock.calls.map(([name]) => name)).not.toContain('b.xml');
    });

    test("a part whose bytes don't inflate spends nothing", () => {
        const damaged = { ...deflated('a.xml', '<a/>'), body: new Uint8Array([0xff]), size: MAX_PACKAGE_XML_BYTES };
        const pkg = openXmlPackage(build([damaged, deflated('b.xml', '<b/>')]), parseXml, 'Too large');
        expect(thrown(() => pkg.part('a.xml'))).toMatchObject({ code: 'corrupt' });
        expect(pkg.part('b.xml')?.local).toBe('b');
    });

    test('the parts past the tags left are 413 before they parse', () => {
        const parses = spyOn(xml, 'parseXml');
        spies.push(parses);
        const tags = (count: number) => `<a>${'<b/>'.repeat(count - 2)}</a>`;
        const pkg = open({ 'a.xml': tags(MAX_PACKAGE_XML_TAGS / 2), 'b.xml': tags(MAX_PACKAGE_XML_TAGS / 2 + 1) });
        expect(pkg.part('a.xml')?.local).toBe('a');
        expect(parses).toHaveBeenCalledTimes(1);
        expect(thrown(() => pkg.part('b.xml'))).toMatchObject({ status: 413, message: 'Too large' });
        expect(parses).toHaveBeenCalledTimes(1);
    });
});
