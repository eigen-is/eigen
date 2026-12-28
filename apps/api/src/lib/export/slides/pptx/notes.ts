// The pptx writer's speaker notes: a notes page for each slide that has them, and the one notes master PowerPoint wants
// under those pages, with a theme part of its own. A deck without notes gets none of these parts.

import { DOCUMENT_FONT } from '@workspace/lib/constants/fonts';
import type { Extent, VectorFrame } from '@workspace/lib/vector';
import { DEFAULT_TEXT_BOX_PROPS, slidePtToPx } from '@workspace/lib/vector';
import { THEME_TYPE, themeXml } from '../../../ooxml/drawingml';
import { R_NS } from '../../../ooxml/ooxml';
import type { PackagePart } from '../../../ooxml/opc';
import { partRelationships, relationshipsXml } from '../../../ooxml/opc';
import { NOTES_MASTER_TYPE, NOTES_SLIDE_TYPE } from '../../../ooxml/presentationml';
import { paragraphsOf } from '../text';
import type { Deck } from './package';
import { COLOR_MAP, GROUP_PROPERTIES, NAMESPACES } from './package';
import { textBodyXml } from './text';

// The notes page, A4-like and upright, in EMU.
export const NOTES_PAGE = { cx: 6_858_000, cy: 9_144_000 };
// PowerPoint's own size for notes, in pt.
const NOTES_FONT_SIZE = 12;

// `slideSize` is the deck's, whose shape the slide's picture on the page takes.
export function notesParts(frames: VectorFrame[], slideSize: Extent, deck: Deck): PackagePart[] {
    const pages = frames.flatMap(({ notes }, i): PackagePart[] => {
        if (!notes) return [];
        const part = partRelationships();
        part.relate('notesMaster', '../notesMasters/notesMaster1.xml');
        part.relate('slide', `../slides/slide${i + 1}.xml`);
        const text = textBodyXml({ deck, part, shapes: 1, ground: undefined }, paragraphsOf(notes), {
            ...DEFAULT_TEXT_BOX_PROPS,
            fontFamily: DOCUMENT_FONT,
            fontSize: slidePtToPx(NOTES_FONT_SIZE, deck.slideWidth),
            color: '#000000',
            bold: false,
            italic: false,
            underline: false,
            strike: false,
            inset: 0,
            wrap: true,
            autoFit: false,
            opacity: 1,
        });
        const xml = `<p:notes ${NAMESPACES}><p:cSld>${pageTree('', '', text)}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;
        return [
            [`ppt/notesSlides/notesSlide${i + 1}.xml`, xml, NOTES_SLIDE_TYPE],
            [`ppt/notesSlides/_rels/notesSlide${i + 1}.xml.rels`, relationshipsXml(part.relationships)],
        ];
    });
    if (pages.length === 0) return [];
    return [
        ['ppt/notesMasters/notesMaster1.xml', notesMasterXml(slideSize), NOTES_MASTER_TYPE],
        [
            'ppt/notesMasters/_rels/notesMaster1.xml.rels',
            relationshipsXml([{ type: `${R_NS}/theme`, target: '../theme/theme2.xml' }]),
        ],
        ['ppt/theme/theme2.xml', themeXml(DOCUMENT_FONT), THEME_TYPE],
        ...pages,
    ];
}

// PowerPoint's own page: the slide's picture above, the text below in 12 pt.
function notesMasterXml(slideSize: Extent): string {
    const height = 3_086_100;
    const width = Math.round((height * slideSize.width) / slideSize.height);
    const picture = boxXml((NOTES_PAGE.cx - width) / 2, 1_143_000, width, height);
    const text = boxXml(685_800, 4_400_550, 5_486_400, 3_600_450);
    return `<p:notesMaster ${NAMESPACES}><p:cSld>${pageTree(picture, text, '<p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody>')}</p:cSld>${COLOR_MAP}<p:notesStyle><a:lvl1pPr><a:defRPr sz="${NOTES_FONT_SIZE * 100}"/></a:lvl1pPr></p:notesStyle></p:notesMaster>`;
}

// The page's two placeholders. Those of a slide's page state no box, so they take the master's.
function pageTree(pictureBox: string, textBox: string, textBody: string): string {
    const picture = `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide image"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr>${pictureBox}</p:spPr></p:sp>`;
    const text = `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr>${textBox}</p:spPr>${textBody}</p:sp>`;
    return `<p:spTree>${GROUP_PROPERTIES}${picture}${text}</p:spTree>`;
}

function boxXml(x: number, y: number, cx: number, cy: number): string {
    return `<a:xfrm><a:off x="${Math.round(x)}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`;
}
