import { ODP_MIME } from '@workspace/lib/constants/mime';
import type { BackgroundFill } from '@workspace/lib/types/background';
import type { NewVectorElement, SlidePage, VectorElement } from '@workspace/lib/vector';
import {
    elementsInFrame,
    generateNKeysBetween,
    readVectorFromDoc,
    SLIDES_STYLE_DEFAULTS,
    serializeBackgroundFill,
    writeElementInDoc,
    writeFrameInDoc,
} from '@workspace/lib/vector';
import * as Y from 'yjs';
import type { ZipWriteEntry } from '../../lib/core/zip';
import { MAX_DECOMPRESSED_BYTES, writeZip } from '../../lib/core/zip';
import type { TransformWarning } from '../../lib/document/transform/protocol';
import { lossCounter } from '../../lib/document/transform/protocol';
import type { PackageMedia } from '../../lib/export/export-image';
import { writeOdp } from '../../lib/export/slides/odp/to-odp';
import type { ReadDeck, ReadOptions } from '../../lib/import/slides/deck';
import { readOdp } from '../../lib/import/slides/odp/from-odp';
import { XMLNS } from './odf';

// Presentations built part by part, as another program or a hostile hand would, and decks written by Eigen's own
// writer. The built slide is 960 by 540 pt, so a point in a file is 2 px on the frame.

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
            { name: 'mimetype', data: ODP_MIME, store: true },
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

export function readParts(parts: OdpParts, deck?: ReadOptions['deck']): ReadDeck {
    return readOdp(buildOdp(parts), { maxMediaBytes: MAX_DECOMPRESSED_BYTES, deck });
}

export const graphic = (name: string, properties: string) =>
    `<style:style style:name="${name}" style:family="graphic"><style:graphic-properties ${properties}/></style:style>`;

export const at = (x: number, y: number, width: number, height: number) =>
    `svg:x="${x}pt" svg:y="${y}pt" svg:width="${width}pt" svg:height="${height}pt"`;

export const p = (text: string, attributes = '') => `<text:p ${attributes}>${text}</text:p>`;

// A deck of one slide for each list of elements, white and without a name or notes unless `frames` says so, as the
// writer turns it into a file.
export function writtenDeck(
    slides: NewVectorElement[][],
    media: PackageMedia[] = [],
    page: Partial<SlidePage> = {},
    frames: { name?: string; background?: BackgroundFill; notes?: string }[] = [],
): { odp: Uint8Array; lost: TransformWarning[]; stored: VectorElement[][] } {
    const doc = new Y.Doc();
    for (const [key, value] of Object.entries(page)) doc.getMap('meta').set(key, value);
    const order = generateNKeysBetween(null, null, slides.length);
    for (const [slide, elements] of slides.entries()) {
        const frameId = `f${slide}`;
        const { name = '', background, notes } = frames[slide] ?? {};
        writeFrameInDoc(doc, {
            id: frameId,
            index: order[slide],
            name,
            background: background ? serializeBackgroundFill(background) : '',
            notes,
        });
        const keys = generateNKeysBetween(null, null, elements.length);
        for (const [i, element] of elements.entries())
            writeElementInDoc(doc, { ...element, frameId }, keys[i], SLIDES_STYLE_DEFAULTS, `e${slide}-${i}`);
    }
    const scene = readVectorFromDoc(doc);
    const losses = lossCounter();
    return {
        odp: writeOdp(scene, { title: 'deck.eigenslides', media, lost: losses.lost }),
        lost: losses.warnings(),
        stored: scene.frames.map(({ id }) => elementsInFrame(scene.elements, id)),
    };
}
