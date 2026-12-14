// One pass over a paste's DataTransfer that reads every clipboard flavor once, such as Eigen's own items, an SVG
// or plain text. Each app's paste handler then reads the fields in its own order.

import type { EigenClipboardData, EigenClipboardItem } from '../../types/clipboard';
import { readEigenClipboard, readSvgClipboardWithItems } from './clipboard';

// The SVG and the image items its names resolve through. Only the canvas turns an SVG of ours back into its elements.
export type ClassifiedSvg = {
    svg: string;
    items: EigenClipboardItem[];
};

type ClassifiedPaste = {
    svg?: ClassifiedSvg;
    eigen?: EigenClipboardData;
    imageFiles: File[];
    files: File[];
    html: string;
    text: string;
};

// `internalMarkerText` is the table marker of Sheets' own copy, which Sheets pastes from memory.
export function classifyPaste(cd: DataTransfer, opts?: { internalMarkerText?: string }): ClassifiedPaste {
    const html = cd.getData('text/html');
    const text = cd.getData('text/plain');
    const files = Array.from(cd.files);
    const imageFiles = files.filter((f) => f.type.startsWith('image/'));

    const internalMarker = opts?.internalMarkerText ? html.includes(opts.internalMarkerText) : false;

    const eigenData = internalMarker ? null : readEigenClipboard(cd);
    const svgPayload = internalMarker ? null : readSvgClipboardWithItems(cd, eigenData);

    return {
        svg: svgPayload ?? undefined,
        eigen: eigenData ?? undefined,
        imageFiles,
        files,
        html,
        text,
    };
}
