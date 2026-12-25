import { beforeAll, describe, expect, test } from 'bun:test';
import { getSchema } from '@tiptap/core';
import { prosemirrorJSONToYDoc } from '@tiptap/y-tiptap';
import {
    BAND_ROOTS,
    DEFAULT_NORMAL_STYLE,
    DEFAULT_PAGE_SETUP,
    getDocExtensions,
    PAGE_ROOT,
    pageRecord,
    STYLE_ROOT,
} from '@workspace/lib/docs/eigendoc';
import type { DrivePath } from '@workspace/lib/types/drive';
import { writeMathml } from '@workspace/math';
import * as Y from 'yjs';
import {
    commitEigendocImport,
    readEigendocBands,
    readEigendocFromDoc,
    readEigendocPage,
    readEigendocStyle,
} from '../../lib/document/doc';
import { docSchema } from '../../lib/document/doc-schema';
import { captureCollabSource } from '../../lib/document/transform/collab-source';
import { getHome } from '../../lib/home/get-home';
import { seedBand, seedEigendoc } from '../fixtures/golden-documents';
import { readPersistedDoc } from '../fixtures/transform-results';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestContext } from '../setup';
import { driveGet, drivePost, getTestContext } from '../setup';

const extensions = getDocExtensions();
const schema = getSchema(extensions);

describe('document/doc', () => {
    let ctx: TestContext;
    let mountId: string;
    let folderId: string;

    // Each run's documents go in a folder of its own, so a rerun can create the same names again.
    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = 'default';
        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        const folder = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${root.id}`,
            { folderName: `run-${crypto.randomUUID()}` },
        );
        folderId = folder.id;
    });

    test('round-trip: a committed eigendoc reads back the same shape once persisted', async () => {
        const docPath = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${folderId}/create/doc`,
            { fileName: 'round-trip-doc' },
        );

        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument(mountId, docPath.id);
        const json = {
            type: 'doc',
            content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'Hello, world!' }] },
                { type: 'paragraph', content: [{ type: 'text', text: 'Second paragraph.' }] },
            ],
        };

        seedEigendoc(collab.doc, json);

        const { mount, path } = await home.drive.resolveFile(mountId, docPath.id);
        const persisted = await readPersistedDoc(mount, path);

        expect(readEigendocFromDoc(persisted)).toMatchObject(json);
        persisted.destroy();
    });

    test('commitEigendocImport replaces the body, the bands, the page and the Normal in one transaction', () => {
        const doc = new Y.Doc();
        seedEigendoc(doc, {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'PRIOR' }] }],
        });
        for (const root of BAND_ROOTS) {
            const band = prosemirrorJSONToYDoc(
                schema,
                { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'LETTERHEAD' }] }] },
                root,
            );
            Y.applyUpdate(doc, Y.encodeStateAsUpdate(band));
            band.destroy();
        }
        doc.getMap(PAGE_ROOT).set('marginLeft', 50);
        doc.getMap(PAGE_ROOT).set('differentFirstPage', true);
        // A paged file into a page-less doc: every key is the file's, so the doc is paged again.
        doc.getMap(PAGE_ROOT).set('pageless', true);
        doc.getMap(STYLE_ROOT).set('font', 'JetBrains Mono');
        doc.getMap(STYLE_ROOT).set('color', '#ff0000');

        const tempDoc = prosemirrorJSONToYDoc(
            schema,
            { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'IMPORTED' }] }] },
            'default',
        );
        const letter = {
            width: 279.4,
            height: 215.9,
            margin: { top: 10, right: 10, bottom: 10, left: 10 },
            headerDistance: 8,
            footerDistance: 10,
            differentFirstPage: false,
            pageless: false,
        };
        let transactions = 0;
        doc.on('afterTransaction', () => transactions++);
        const style = { ...DEFAULT_NORMAL_STYLE, size: 12, lineSpacing: 1.15, spaceAfter: 10 };
        commitEigendocImport(doc, { update: Y.encodeStateAsUpdate(tempDoc), page: letter, style });
        tempDoc.destroy();

        expect(transactions).toBe(1);
        const json = JSON.stringify(readEigendocFromDoc(doc));
        expect(json).toContain('IMPORTED');
        expect(json).not.toContain('PRIOR');
        for (const root of BAND_ROOTS) expect(doc.getXmlFragment(root).length).toBe(0);
        expect(doc.getMap(PAGE_ROOT).toJSON()).toEqual(pageRecord(letter));
        expect(readEigendocPage(doc)).toEqual(letter);
        // Every key, the default's too, so the file's Normal replaces the doc's whole.
        expect(doc.getMap(STYLE_ROOT).toJSON()).toEqual(style);
        expect(readEigendocStyle(doc)).toEqual(style);
        doc.destroy();
    });

    describe('readEigendocBands', () => {
        const text = (value: string) => ({ type: 'paragraph', content: [{ type: 'text', text: value }] });

        test('reads each band with content, and the first-page ones only when page 1 differs', () => {
            const doc = new Y.Doc();
            seedBand(doc, 'header', text('Acme'));
            seedBand(doc, 'footer', { type: 'paragraph', content: [{ type: 'pageNumber', attrs: { kind: 'page' } }] });
            seedBand(doc, 'headerFirst', text('Letterhead'));
            seedBand(doc, 'footerFirst', { type: 'paragraph', content: [{ type: 'hardBreak' }] }, text('  '));

            expect(Object.keys(readEigendocBands(doc))).toEqual(['header', 'footer']);
            doc.getMap(PAGE_ROOT).set('differentFirstPage', true);
            const bands = readEigendocBands(doc);
            expect(Object.keys(bands)).toEqual(['header', 'footer', 'headerFirst']);
            expect(JSON.stringify(bands.headerFirst)).toContain('Letterhead');
            doc.destroy();
        });

        // A band's schema has none of them, so only a forged peer writes one; the reader leaves it out of every render.
        test('drops the nodes a band leaves out, and a band that holds nothing else reads as none', () => {
            const doc = new Y.Doc();
            seedBand(doc, 'header', { type: 'title', content: [{ type: 'text', text: 'FORGED' }] }, text('Acme'));
            seedBand(
                doc,
                'footer',
                { type: 'pageBreak' },
                { type: 'codeBlock', content: [{ type: 'text', text: 'x' }] },
            );

            const bands = readEigendocBands(doc);
            expect(bands.header).toEqual({ type: 'doc', content: [text('Acme')] });
            expect(bands.footer).toBeUndefined();
            doc.destroy();
        });

        // The server has no DOMParser; the band's equation reads through the server's parser.
        test('reads an equation in a band with the server parser', () => {
            const doc = new Y.Doc();
            const mathml = writeMathml([{ kind: 'identifier', text: 'x' }]);
            seedBand(doc, 'header', { type: 'paragraph', content: [{ type: 'equation', attrs: { mathml } }] });
            expect(readEigendocBands(doc).header).toEqual({
                type: 'doc',
                content: [{ type: 'paragraph', content: [{ type: 'equation', attrs: { mathml, display: false } }] }],
            });
            doc.destroy();
        });
    });

    // The renderers read a stored doc through docSchema's twin, whose marks are in reverse, and doc-export covers that one.
    test('docSchema makes a cell with a forged span one without', () => {
        const cell = { type: 'tableCell', attrs: { colspan: 1e9 }, content: [{ type: 'paragraph' }] };
        expect(docSchema().nodeFromJSON(cell).attrs['colspan']).toBe(1);
    });

    test('a doc with no page or style map reads the default page and Normal', () => {
        const doc = new Y.Doc();
        expect(readEigendocPage(doc)).toEqual(DEFAULT_PAGE_SETUP);
        expect(readEigendocStyle(doc)).toEqual(DEFAULT_NORMAL_STYLE);
        doc.destroy();
    });

    test('reading an eigendoc container without a data.db throws', async () => {
        const folder = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${folderId}`,
            { folderName: 'no-data-db.eigendoc' },
        );

        const home = await getHome(ctx.alice.user.id);
        const { mount, path } = await home.drive.resolveFile(mountId, folder.id);

        expect((await rejectionOf(captureCollabSource(mount, path))).message).toContain('data.db missing');
    });
});
