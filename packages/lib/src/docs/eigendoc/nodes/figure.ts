// The Docs image node: an inline atom that names its image by media name, in the frame it shares with the chart. It
// stores a width, and a height only when the picture is stretched off its own ratio or cropped. A crop and a flip change
// how the picture draws, never its file, and every surface that draws one, such as the editor or the export, takes the
// place of the picture in its frame from here. It reads an image back from Eigen's own span, a <figure> or a bare <img>,
// so a copy, an export and another app's HTML paste as one.

import type { CommandProps } from '@tiptap/core';
import { Node } from '@tiptap/core';
import type { DOMOutputSpec } from '@tiptap/pm/model';
import { cropCss, flipCss, NO_CROP, parseCrop } from '../../../vector';
import type { FigureFrameAttrs } from './figure-frame';
import {
    figureFrameAttributes,
    figureFrameHTML,
    isOwnSpan,
    readFigureFrameAttrs,
    readFrameSide,
    updateFigureNodes,
} from './figure-frame';

// The node's attribute set, as it comes back off a stored document (every attr defaults to null). With no height, the
// picture's height follows its own ratio. A crop is the text parseCrop reads, and its width and height are the frame the
// rest of the picture is cut off at. A flip is true or null, as a stored null takes no room in the document.
export type FigureAttrs = FigureFrameAttrs & {
    mediaName?: string | null;
    src?: string | null;
    alt?: string | null;
    width?: number | null;
    height?: number | null;
    crop?: string | null;
    flipH?: true | null;
    flipV?: true | null;
};

declare module '@tiptap/core' {
    interface Commands<ReturnType> {
        figure: {
            setFigure: (options: FigureAttrs & { mediaName: string }) => ReturnType;
            updateFigure: (attributes: FigureAttrs) => ReturnType;
        };
    }
}

// A figure's attributes off untyped ones (TipTap's getAttributes): a value of the wrong type reads as unset, and the
// width and the height read as the frame reads every stored side. A crop with no frame to draw it in reads as none.
export function readFigureAttrs(attrs: Record<string, unknown>): FigureAttrs {
    const text = (key: keyof FigureAttrs) => {
        const value = attrs[key];
        return typeof value === 'string' ? value : null;
    };
    const width = readFrameSide(attrs['width']);
    const height = readFrameSide(attrs['height']);
    return {
        mediaName: text('mediaName'),
        src: text('src'),
        alt: text('alt'),
        width,
        height,
        crop: width && height && parseCrop(attrs['crop']) ? text('crop') : null,
        flipH: attrs['flipH'] === true || null,
        flipV: attrs['flipV'] === true || null,
        ...readFigureFrameAttrs(attrs),
    };
}

// How a figure draws its picture, as CSS: the flip, which goes on the picture or on the frame that clips it, and the
// whole picture's place in that frame, in shares of the frame.
export function figurePictureStyle(figure: FigureAttrs) {
    const { left, top, width, height } = cropCss(parseCrop(figure.crop) ?? NO_CROP);
    return { flip: { transform: flipCss(figure) }, place: { left, top, width, height } };
}

export const inlineStyle = (style: Record<string, string | undefined>) =>
    Object.entries(style)
        .flatMap(([name, value]) => (value ? [`${name}: ${value}`] : []))
        .join('; ');

// A crop and flips as the <img> carries them, so a copy or an export pastes back with them. The style that draws them
// is never read back.
export const figurePictureData = ({ crop, flipH, flipV }: FigureAttrs): Record<string, string> => ({
    ...(crop && { 'data-crop': crop }),
    ...(flipH && { 'data-flip-h': '' }),
    ...(flipV && { 'data-flip-v': '' }),
});

const ownImg = (element: HTMLElement) => (isOwnSpan(element) ? element.querySelector('img') : null);

const flipAttribute = (name: string) => ({
    default: null,
    parseHTML: (element: HTMLElement) => ownImg(element)?.hasAttribute(name) || null,
});

// Attributes of a `<figure>` or a `span.figure`; no img, no figure. The frame's attributes and width parse on their own.
function figureAttrsOf(dom: HTMLElement): FigureAttrs | false {
    const img = dom.querySelector('img');
    if (!img) return false;
    return {
        src: img.getAttribute('src'),
        alt: img.getAttribute('alt'),
        mediaName: img.getAttribute('data-media-name'),
    };
}

export const FigureNode = Node.create({
    name: 'figure',

    group: 'inline',

    inline: true,

    atom: true,

    draggable: true,

    addAttributes() {
        const { caption, commentCardId, alignment, layout, offsetX, offsetY } = figureFrameAttributes();
        return {
            mediaName: { default: null },
            src: { default: null },
            alt: { default: null },
            caption,
            commentCardId,
            width: {
                default: null,
                parseHTML: (element: HTMLElement) => {
                    const img = element.querySelector<HTMLElement>('img') ?? element;
                    const styleWidth = img.style?.width;
                    const width = img.getAttribute('width') || (styleWidth?.endsWith('px') ? styleWidth : '');
                    return readFrameSide(Number.parseFloat(width));
                },
            },
            // Only Eigen's own span: a web page's <img width height> often carries a size its CSS overrides, and would
            // paste stretched.
            height: {
                default: null,
                parseHTML: (element: HTMLElement) =>
                    readFrameSide(Number.parseFloat(ownImg(element)?.getAttribute('height') ?? '')),
            },
            crop: {
                default: null,
                parseHTML: (element: HTMLElement) => {
                    const crop = ownImg(element)?.getAttribute('data-crop');
                    return crop && parseCrop(crop) ? crop : null;
                },
            },
            flipH: flipAttribute('data-flip-h'),
            flipV: flipAttribute('data-flip-v'),
            alignment,
            layout,
            offsetX,
            offsetY,
        };
    },

    parseHTML() {
        return [
            { tag: 'figure', getAttrs: figureAttrsOf, priority: 60 },
            // The figure as the schema and the export write it: spans, which a paragraph can hold.
            { tag: 'span.figure', getAttrs: figureAttrsOf, priority: 60 },
            {
                tag: 'img[data-media-name]',
                priority: 51,
                getAttrs(el) {
                    return {
                        mediaName: el.getAttribute('data-media-name'),
                        src: el.getAttribute('src'),
                        alt: el.getAttribute('alt'),
                    };
                },
            },
            {
                tag: 'img[src]',
                priority: 50,
                getAttrs(el) {
                    return {
                        src: el.getAttribute('src'),
                        alt: el.getAttribute('alt'),
                    };
                },
            },
        ];
    },

    renderHTML({ node, HTMLAttributes }) {
        const attrs = readFigureAttrs(node.attrs);
        const { width, height } = attrs;
        const { flip, place } = figurePictureStyle(attrs);
        const imgAttrs: Record<string, unknown> = {
            src: HTMLAttributes['src'],
            alt: HTMLAttributes['alt'],
            ...figurePictureData(attrs),
        };
        if (HTMLAttributes['data-media-name'] || HTMLAttributes['mediaName']) {
            imgAttrs['data-media-name'] = HTMLAttributes['data-media-name'] || HTMLAttributes['mediaName'];
        }
        if (HTMLAttributes['width']) {
            imgAttrs['width'] = HTMLAttributes['width'];
        }
        if (HTMLAttributes['height']) {
            imgAttrs['height'] = HTMLAttributes['height'];
        }
        // The stylesheet's height of auto would draw a stretched picture at its own ratio.
        const shape = width && height ? `${width} / ${height}` : undefined;
        const style = inlineStyle(attrs.crop ? place : { 'aspect-ratio': shape, ...flip });
        if (style) imgAttrs['style'] = style;
        const img: DOMOutputSpec = ['img', imgAttrs];
        // An empty SVG gives the frame its size: a narrow column shrinks one as it does a picture, its ratio kept.
        const picture: DOMOutputSpec = attrs.crop
            ? [
                  'span',
                  { class: 'figure-crop', style: inlineStyle(flip) || null },
                  [
                      'http://www.w3.org/2000/svg svg',
                      { width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true' },
                  ],
                  img,
              ]
            : img;
        return figureFrameHTML({ class: 'figure' }, attrs, picture);
    },

    addCommands() {
        return {
            setFigure:
                (options) =>
                ({ commands }: CommandProps) => {
                    return commands.insertContent({
                        type: this.name,
                        attrs: options,
                    });
                },
            updateFigure: (attributes) => updateFigureNodes(this.name, attributes),
        };
    },
});
