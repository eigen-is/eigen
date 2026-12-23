// What the shared picture rows, such as Crop image and Flip, do to the selected picture of a Docs editor, for the Image
// panel, the picture's right-click menu and Format › Image alike. Crop image starts or ends crop mode, and each other row
// is one write that keeps the picture selected.

import type { Editor } from '@tiptap/react';
import { readFigureAttrs } from '@workspace/lib/docs/eigendoc';
import type { ImageActions } from '@workspace/ui/components/context-menu';
import { ImageMenuItems } from '@workspace/ui/components/context-menu';
import { canCrop, endCropping, startCropping } from './extensions/figure-crop';
import { isCropping } from './extensions/figure-frame';

export function imageActions(editor: Editor): Required<ImageActions> & { cropping: boolean } {
    const { from } = editor.state.selection;
    const { crop, flipH, flipV } = readFigureAttrs(editor.getAttributes('figure'));
    return {
        cropping: isCropping(editor.state),
        canCrop: canCrop(editor, from),
        onCrop: () => endCropping(editor) || startCropping(editor, from),
        onFlip: (axis) =>
            editor.commands.updateFigure(
                axis === 'horizontal' ? { flipH: flipH ? null : true } : { flipV: flipV ? null : true },
            ),
        canReset: !!crop,
        // With no height stored, the picture draws at its own ratio.
        onReset: () => editor.commands.updateFigure({ crop: null, height: null }),
    };
}

// Mounted as its menu opens, so it reads the picture selected then.
export function FigureImageMenuItems({ editor }: { editor: Editor }) {
    const { onCrop, ...actions } = imageActions(editor);
    return <ImageMenuItems {...actions} onCrop={editor.storage.figure.crop ? onCrop : undefined} />;
}
