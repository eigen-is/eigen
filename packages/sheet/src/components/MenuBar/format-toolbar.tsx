// The workbook bar's format icon row, modeled on the docs toolbar: the font, bold, the colors and the alignment.
// It offers what the Format menu offers and replaces none of it, so every icon it folds away on a narrow bar is still
// a row of that menu, and both write through the same writers. A viewer gets no icon row.

import { nextFontSize } from '@workspace/lib/constants/fonts';
import { ToolbarSeparator, TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { ColorPickerButton, FontSizeStepper } from '@workspace/ui/components/media';
import { FontPicker } from '@workspace/ui/components/media/font-picker';
import { AlignCenter, AlignLeft, AlignRight, Baseline, Bold, Highlighter, Italic } from 'lucide-react';
import { useContext } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { useCellEditorRefocus } from '../../hooks/useCellEditorRefocus';
import type { RunStyle } from '../../state';
import { HORIZONTAL_ALIGNS, runStyleOf } from '../../state';
import { formatCells, toggleLook } from '../../state/writers/looks';

// The controls show the anchor cell's colors, font and alignment. While a cell is open, they show the
// run at its `caret` instead, as the docs toolbar does.
export function FormatToolbar({ caret }: { caret: RunStyle | null }) {
    const { setContext } = useContext(WorkbookContext);
    const allowEdit = useWorkbook((c) => c.allowEdit);
    // The look alone, not the anchor cell's value: the book hands out one look object per look, so a move onto a cell
    // that looks the same renders nothing.
    const look = useWorkbook((c) => {
        const selection = c.selections?.at(-1);
        const row = selection?.row_focus ?? selection?.row[0];
        const column = selection?.column_focus ?? selection?.column[0];
        return row == null || column == null ? undefined : c.book.sheet(c.currentSheetId)?.look(row, column);
    });
    const refocusCellEditor = useCellEditorRefocus();

    if (!allowEdit) return null;

    const textColor = caret?.fc ?? look?.fc ?? '';
    const fillColor = look?.bg ?? '';
    const align = look?.ht == null ? undefined : HORIZONTAL_ALIGNS[look.ht];
    const { ff: fontName, fs: fontSize, bl, it } = caret ?? runStyleOf(look);
    const setFontSize = (size: number) => setContext((ctx, apply) => formatCells(ctx, apply, { fs: size }));

    // The row folds from its right end. Each breakpoint is the bar width at which a part fits beside the menus,
    // measured with the font picker showing its widest font.
    return (
        <div className="hidden @[1000px]:flex items-center gap-0.5" role="toolbar" aria-label="Formatting">
            <FontPicker
                value={fontName}
                onCloseAutoFocus={refocusCellEditor}
                onChange={(name) => setContext((ctx, apply) => formatCells(ctx, apply, { ff: name }))}
            />

            <ToolbarSeparator />

            <FontSizeStepper
                value={fontSize}
                onChange={setFontSize}
                onStep={(by) => setFontSize(nextFontSize(fontSize, by))}
                returnFocus={refocusCellEditor}
            />

            <ToolbarSeparator />

            <TooltipButton
                icon={Bold}
                tooltipText="Bold"
                active={bl === 1}
                preventFocusLoss
                onClick={() => setContext((ctx, apply) => toggleLook(ctx, apply, 'bl'))}
            />
            <TooltipButton
                icon={Italic}
                tooltipText="Italic"
                active={it === 1}
                preventFocusLoss
                onClick={() => setContext((ctx, apply) => toggleLook(ctx, apply, 'it'))}
            />

            <div className="hidden @[1080px]:flex items-center gap-0.5">
                <ToolbarSeparator />

                <ColorPickerButton
                    icon={Baseline}
                    tooltipText="Text color"
                    value={textColor}
                    resetLabel="Default"
                    showSwatch
                    popoverClassName="sheet-mousedown-cancel"
                    onCloseAutoFocus={refocusCellEditor}
                    onChange={(color) =>
                        setContext((ctx, apply) => formatCells(ctx, apply, { fc: color || undefined }))
                    }
                />

                <ColorPickerButton
                    icon={Highlighter}
                    tooltipText="Fill color"
                    value={fillColor}
                    resetLabel="Default"
                    showSwatch
                    popoverClassName="sheet-mousedown-cancel"
                    onCloseAutoFocus={refocusCellEditor}
                    onChange={(color) =>
                        setContext((ctx, apply) => formatCells(ctx, apply, { bg: color || undefined }))
                    }
                />
            </div>

            <div className="hidden @[1190px]:flex items-center gap-0.5">
                <ToolbarSeparator />

                <TooltipButton
                    icon={AlignLeft}
                    tooltipText="Align left"
                    active={align === 'left'}
                    preventFocusLoss
                    onClick={() =>
                        setContext((ctx, apply) => formatCells(ctx, apply, { ht: HORIZONTAL_ALIGNS.indexOf('left') }))
                    }
                />
                <TooltipButton
                    icon={AlignCenter}
                    tooltipText="Align center"
                    active={align === 'center'}
                    preventFocusLoss
                    onClick={() =>
                        setContext((ctx, apply) => formatCells(ctx, apply, { ht: HORIZONTAL_ALIGNS.indexOf('center') }))
                    }
                />
                <TooltipButton
                    icon={AlignRight}
                    tooltipText="Align right"
                    active={align === 'right'}
                    preventFocusLoss
                    onClick={() =>
                        setContext((ctx, apply) => formatCells(ctx, apply, { ht: HORIZONTAL_ALIGNS.indexOf('right') }))
                    }
                />
            </div>
        </div>
    );
}
