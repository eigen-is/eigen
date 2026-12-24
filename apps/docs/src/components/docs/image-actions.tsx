// What the shared picture rows, such as Crop image and Flip, do to the selected picture of a Docs editor, for the Image
// panel, the picture's right-click menu and Format › Image alike. Crop image starts or ends crop mode, and each other row
// is one write that keeps the picture selected. A row reads the picture when it is clicked, as the panel keeps its
// handlers while the picture changes.

import type { Editor } from '@tiptap/react';
import type { FigureAttrs } from '@workspace/lib/docs/eigendoc';
import { readFigureAttrs } from '@workspace/lib/docs/eigendoc';
import type { ImageActions } from '@workspace/ui/components/context-menu';
import { ImageMenuItems } from '@workspace/ui/components/context-menu';
import { canCrop, canReset, endCropping, startCropping } from './extensions/figure-crop';
import { isCropping } from './extensions/figure-frame';

export function imageActions(editor: Editor): Required<ImageActions> & { cropping: boolean } {
    const picture = () => readFigureAttrs(editor.getAttributes('figure'));
    const write = (attributes: FigureAttrs) => {
        editor.commands.updateFigure(attributes);
        // The crop's keys are the editor's, and a panel's button took the focus.
        if (isCropping(editor.state)) editor.view.focus();
    };
    return {
        cropping: isCropping(editor.state),
        canCrop: canCrop(editor, editor.state.selection.from),
        onCrop: () => endCropping(editor) || startCropping(editor, editor.state.selection.from),
        onFlip: (axis) => {
            const { flipH, flipV } = picture();
            write(axis === 'horizontal' ? { flipH: flipH ? null : true } : { flipV: flipV ? null : true });
        },
        canReset: canReset(editor, editor.state.selection.from),
        // With no height stored, the picture draws at its own ratio.
        onReset: () => write({ crop: null, height: null }),
    };
}

// Mounted as its menu opens, so it reads the picture selected then.
export function FigureImageMenuItems({ editor }: { editor: Editor }) {
    const { onCrop, ...actions } = imageActions(editor);
    return <ImageMenuItems {...actions} onCrop={editor.storage.figure.crop ? onCrop : undefined} />;
}
