// What the shared picture rows, such as Flip and Reset image, do to the selected picture of a Docs editor, for the
// Image panel, the picture's right-click menu and Format › Image alike. Each is one write that keeps it selected.

import type { Editor } from '@tiptap/react';
import { readFigureAttrs } from '@workspace/lib/docs/eigendoc';
import type { ImageActions } from '@workspace/ui/components/context-menu';
import { ImageMenuItems } from '@workspace/ui/components/context-menu';

export function imageActions(editor: Editor): ImageActions {
    const { crop, flipH, flipV } = readFigureAttrs(editor.getAttributes('figure'));
    return {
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
export const FigureImageMenuItems = ({ editor }: { editor: Editor }) => <ImageMenuItems {...imageActions(editor)} />;
