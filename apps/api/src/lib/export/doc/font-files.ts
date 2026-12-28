// The faces an exported document file carries, so a program without Eigen's fonts draws the doc in them. A writer records
// each face its text draws in with addFace, and embeds the files of those alone, whole, so a reader can type new
// characters.

import excalifontRegular from '@workspace/ui/assets/fonts/excalifont/Excalifont-Regular.ttf' with { type: 'file' };
import interBold from '@workspace/ui/assets/fonts/inter/Inter-Bold-renamed.ttf' with { type: 'file' };
import interBoldItalic from '@workspace/ui/assets/fonts/inter/Inter-BoldItalic-renamed.ttf' with { type: 'file' };
import interItalic from '@workspace/ui/assets/fonts/inter/Inter-Italic.ttf' with { type: 'file' };
import interRegular from '@workspace/ui/assets/fonts/inter/Inter-Regular.ttf' with { type: 'file' };
import monoBold from '@workspace/ui/assets/fonts/jetbrains-mono/JetBrainsMono-Bold-renamed.ttf' with { type: 'file' };
import monoBoldItalic from '@workspace/ui/assets/fonts/jetbrains-mono/JetBrainsMono-BoldItalic-renamed.ttf' with {
    type: 'file',
};
import monoItalic from '@workspace/ui/assets/fonts/jetbrains-mono/JetBrainsMono-Italic.ttf' with { type: 'file' };
import monoRegular from '@workspace/ui/assets/fonts/jetbrains-mono/JetBrainsMono-Regular.ttf' with { type: 'file' };
import serifBold from '@workspace/ui/assets/fonts/source-serif/SourceSerif4-Bold.ttf' with { type: 'file' };
import serifBoldItalic from '@workspace/ui/assets/fonts/source-serif/SourceSerif4-BoldIt.ttf' with { type: 'file' };
import serifItalic from '@workspace/ui/assets/fonts/source-serif/SourceSerif4-It.ttf' with { type: 'file' };
import serifRegular from '@workspace/ui/assets/fonts/source-serif/SourceSerif4-Regular.ttf' with { type: 'file' };

type FontFiles = { Regular: string; Italic?: string; Bold?: string; BoldItalic?: string };

// The static faces per EIGEN_FONTS name, in its order. A family without a file for a slot has none.
// Inter's and JetBrains Mono's Bold slots hold their 600s renamed Bold, the weight the editor draws bold in.
export const FONT_FILES: ReadonlyMap<string, FontFiles> = new Map([
    ['Inter', { Regular: interRegular, Italic: interItalic, Bold: interBold, BoldItalic: interBoldItalic }],
    ['Source Serif 4', { Regular: serifRegular, Italic: serifItalic, Bold: serifBold, BoldItalic: serifBoldItalic }],
    ['JetBrains Mono', { Regular: monoRegular, Italic: monoItalic, Bold: monoBold, BoldItalic: monoBoldItalic }],
    ['Excalifont', { Regular: excalifontRegular }],
]);

// In the order a docx names them.
const FONT_SLOTS = ['Regular', 'Bold', 'Italic', 'BoldItalic'] as const satisfies readonly (keyof FontFiles)[];

export type FontSlot = (typeof FONT_SLOTS)[number];

export type Faces = Map<string, Set<FontSlot>>;

// A program synthesizes a face without a file from the Regular.
export function addFace(faces: Faces, family: string, { bold, italic }: { bold: boolean; italic: boolean }): void {
    const files = FONT_FILES.get(family);
    if (!files) return;
    const slot = bold ? (italic ? 'BoldItalic' : 'Bold') : italic ? 'Italic' : 'Regular';
    faces.set(family, (faces.get(family) ?? new Set()).add(files[slot] ? slot : 'Regular'));
}

// The file of each face, in the order of the fonts and of their slots.
export function faceFiles(faces: Faces): { family: string; slot: FontSlot; file: string }[] {
    return [...FONT_FILES].flatMap(([family, files]) =>
        FONT_SLOTS.flatMap((slot) => {
            const file = files[slot];
            return file && faces.get(family)?.has(slot) ? [{ family, slot, file }] : [];
        }),
    );
}
