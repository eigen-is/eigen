// The odt writer's document frame: the page's layout, which gives its paper and margins, and its master page, which
// prints the headers and footers. The writer's entry walks what those hold and packages the frame in styles.xml.

import type { PageSetup } from '@workspace/lib/docs/eigendoc';
import { mmToPt } from '@workspace/lib/docs/eigendoc';
import { pt } from '../../../odf/odf';

// What each header and footer holds, by its element, page 1's own as -first.
export type BandContent = Partial<Record<(typeof BANDS)[number], string>>;

const BANDS = ['header', 'header-first', 'footer', 'footer-first'] as const;

// `automatic` are the styles of the bands' text.
export function pageStylesXml(
    { width, height, margin, headerDistance, footerDistance }: PageSetup,
    bands: BandContent,
    automatic: string,
): string {
    const mm = (value: number) => pt(mmToPt(value));
    // A header stands in the page's margin, which is then the paper above it, and keeps the height down to the text. All
    // of that but a millimeter is a space its content may grow into, which holds a footer at the bottom of the page.
    const edge = (name: 'header' | 'footer', whole: number, distance: number) => {
        const shown = bands[name] !== undefined;
        const height = whole - distance;
        const space = `fo:margin-${name === 'header' ? 'bottom' : 'top'}="${mm(Math.max(0, height - 1))}"`;
        const properties = `<style:header-footer-properties fo:min-height="${mm(height)}" ${space} style:dynamic-spacing="true"/>`;
        return {
            margin: mm(shown ? distance : whole),
            style: shown ? `<style:${name}-style>${properties}</style:${name}-style>` : '',
        };
    };
    const top = edge('header', margin.top, headerDistance);
    const bottom = edge('footer', margin.bottom, footerDistance);
    const sides = `fo:margin-top="${top.margin}" fo:margin-right="${mm(margin.right)}" fo:margin-bottom="${bottom.margin}" fo:margin-left="${mm(margin.left)}"`;
    const orientation = `style:print-orientation="${width > height ? 'landscape' : 'portrait'}"`;
    const properties = `<style:page-layout-properties fo:page-width="${mm(width)}" fo:page-height="${mm(height)}" ${orientation} ${sides}/>`;
    const layout = `<style:page-layout style:name="Page">${properties}${top.style}${bottom.style}</style:page-layout>`;
    const content = BANDS.map((name) =>
        bands[name] === undefined ? '' : `<style:${name}>${bands[name]}</style:${name}>`,
    ).join('');
    return `<office:automatic-styles>${automatic}${layout}</office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page">${content}</style:master-page></office:master-styles>`;
}
