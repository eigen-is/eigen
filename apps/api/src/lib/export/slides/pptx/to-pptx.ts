// The pptx writer's entry: a deck's scene to the bytes of a PowerPoint file, run in the transform process. Each frame is
// a slide of DrawingML shapes. What DrawingML can't draw is counted through the loss counter the caller passes.

import { DOCUMENT_FONT } from '@workspace/lib/constants/fonts';
import { stripEigenExtension } from '@workspace/lib/types/drive';
import type { VectorScene } from '@workspace/lib/vector';
import { elementsInFrame, SLIDE_SIZES, slidePxToPt } from '@workspace/lib/vector';
import { ApiError } from '../../../core/errors';
import type { LossCounter } from '../../../document/transform/protocol';
import { THEME_TYPE, themeXml } from '../../../ooxml/drawingml';
import { A_NS, EMU_PER_POINT, R_NS } from '../../../ooxml/ooxml';
import type { PackagePart } from '../../../ooxml/opc';
import { partRelationships, relationshipsXml, writePackage } from '../../../ooxml/opc';
import {
    PML,
    PRESENTATION_TYPE,
    SCREEN_SLIDE_TYPES,
    SCREEN_SLIDE_WIDTH,
    SLIDE_LAYOUT_TYPE,
    SLIDE_MASTER_TYPE,
    SLIDE_TYPE,
} from '../../../ooxml/presentationml';
import type { PackageMedia } from '../../export-image';
import { OFFICE_IMAGE_CONTENT_TYPES, packageImages } from '../../export-image';
import { officeChartContentTypes, officeCharts } from '../../office-chart';
import { NOTES_PAGE, notesParts } from './notes';
import type { Deck } from './package';
import { LAYOUT_XML, MASTER_XML, NAMESPACES, slideXml } from './package';

// A deck → hand-written PresentationML, one slide per frame, each element as the DrawingML shape that draws it. Takes
// the scene sanitizeSceneHtml returns, and media by name as the main thread's media prep hands it over (an SVG beside
// its PNG).
export function writePptx(
    scene: VectorScene,
    { title, media, lost }: { title: string; media: PackageMedia[]; lost: LossCounter['lost'] },
): Uint8Array {
    if (scene.frames.length === 0) throw new ApiError(400, 'The deck is empty');
    // The deck's own physical size: its width, and its slide size's height at the deck's pt per px.
    const { slideSize, slideWidth } = scene.meta;
    const cx = Math.round(slideWidth * EMU_PER_POINT);
    const cy = Math.round(slidePxToPt(SLIDE_SIZES[slideSize].height, slideWidth) * EMU_PER_POINT);
    const type = slideWidth === SCREEN_SLIDE_WIDTH ? ` type="${SCREEN_SLIDE_TYPES[slideSize]}"` : '';
    const deck: Deck = {
        scale: slidePxToPt(1, slideWidth) * EMU_PER_POINT,
        slideWidth,
        images: packageImages(media, 'ppt/media'),
        charts: officeCharts('ppt'),
        byId: new Map(scene.elements.map((el) => [el.id, el])),
        lost,
    };
    const slides = scene.frames.map((frame, i) => {
        const { xml, relationships } = slideXml(frame, elementsInFrame(scene.elements, frame.id), deck);
        if (frame.notes)
            relationships.push({ type: `${R_NS}/notesSlide`, target: `../notesSlides/notesSlide${i + 1}.xml` });
        return { xml, relationships };
    });

    const presentation = partRelationships();
    const master = presentation.relate('slideMaster', 'slideMasters/slideMaster1.xml');
    const slideIds = slides
        .map((_, i) => `<p:sldId id="${256 + i}" r:id="${presentation.relate('slide', `slides/slide${i + 1}.xml`)}"/>`)
        .join('');
    presentation.relate('theme', 'theme/theme1.xml');
    for (const type of ['presProps', 'viewProps', 'tableStyles']) presentation.relate(type, `${type}.xml`);
    const notes = notesParts(scene.frames, SLIDE_SIZES[slideSize], deck);
    const notesMaster =
        notes.length > 0
            ? `<p:notesMasterIdLst><p:notesMasterId r:id="${presentation.relate('notesMaster', 'notesMasters/notesMaster1.xml')}"/></p:notesMasterIdLst>`
            : '';
    return writePackage({
        main: 'ppt/presentation.xml',
        title: stripEigenExtension(title),
        defaults: { ...OFFICE_IMAGE_CONTENT_TYPES, ...officeChartContentTypes(deck.charts) },
        parts: [
            [
                'ppt/presentation.xml',
                `<p:presentation ${NAMESPACES} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="${master}"/></p:sldMasterIdLst>${notesMaster}<p:sldIdLst>${slideIds}</p:sldIdLst><p:sldSz cx="${cx}" cy="${cy}"${type}/><p:notesSz cx="${NOTES_PAGE.cx}" cy="${NOTES_PAGE.cy}"/></p:presentation>`,
                PRESENTATION_TYPE,
            ],
            ['ppt/_rels/presentation.xml.rels', relationshipsXml(presentation.relationships)],
            ['ppt/presProps.xml', `<p:presentationPr ${NAMESPACES}/>`, `${PML}.presProps+xml`],
            ['ppt/viewProps.xml', `<p:viewPr ${NAMESPACES}/>`, `${PML}.viewProps+xml`],
            [
                'ppt/tableStyles.xml',
                `<a:tblStyleLst xmlns:a="${A_NS}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`,
                `${PML}.tableStyles+xml`,
            ],
            ['ppt/slideMasters/slideMaster1.xml', MASTER_XML, SLIDE_MASTER_TYPE],
            [
                'ppt/slideMasters/_rels/slideMaster1.xml.rels',
                relationshipsXml([
                    { type: `${R_NS}/slideLayout`, target: '../slideLayouts/slideLayout1.xml' },
                    { type: `${R_NS}/theme`, target: '../theme/theme1.xml' },
                ]),
            ],
            ['ppt/slideLayouts/slideLayout1.xml', LAYOUT_XML, SLIDE_LAYOUT_TYPE],
            [
                'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
                relationshipsXml([{ type: `${R_NS}/slideMaster`, target: '../slideMasters/slideMaster1.xml' }]),
            ],
            ['ppt/theme/theme1.xml', themeXml(DOCUMENT_FONT), THEME_TYPE],
            ...slides.flatMap(({ xml, relationships }, i): PackagePart[] => [
                [`ppt/slides/slide${i + 1}.xml`, xml, SLIDE_TYPE],
                [`ppt/slides/_rels/slide${i + 1}.xml.rels`, relationshipsXml(relationships)],
            ]),
            ...notes,
            ...deck.charts.parts,
        ],
        files: [...deck.images.files, ...deck.charts.workbooks],
    });
}
