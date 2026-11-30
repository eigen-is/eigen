// The workbook bar's format icon row, modeled on the docs toolbar: the font, bold, the colors and the alignment.
// It offers what the Format menu offers and replaces none of it, so every icon it folds away on a narrow bar is still
// a row of that menu. No writer of a cell's format is built yet, so each icon says so. A viewer gets no icon row.

import { ToolbarSeparator, TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { ColorPickerButton, FontSizeStepper } from '@workspace/ui/components/media';
import { FontPicker } from '@workspace/ui/components/media/font-picker';
import { AlignCenter, AlignLeft, AlignRight, Baseline, Bold, Highlighter, Italic } from 'lucide-react';
import { useContext } from 'react';
import { WorkbookContext } from '../../context';
import { useCellEditorRefocus } from '../../hooks/useCellEditorRefocus';
import type { RunStyle } from '../../state';
import { HORIZONTAL_ALIGNS, notYet, runStyleOf } from '../../state';
import { useAnchorCell } from '../FormatDialogs/useAnchorCell';

// The controls show the anchor cell's colors, font and alignment. While a cell is open, they show the
// run at its `caret` instead, as the docs toolbar does.
export function FormatToolbar({ caret }: { caret: RunStyle | null }) {
    const { context, setContext } = useContext(WorkbookContext);
    const look = useAnchorCell()?.look;
    const refocusCellEditor = useCellEditorRefocus();

    if (!context.allowEdit) return null;

    const textColor = caret?.fc ?? look?.fc ?? '';
    const fillColor = look?.bg ?? '';
    const align = look?.ht == null ? undefined : HORIZONTAL_ALIGNS[look.ht];
    const { ff: fontName, fs: fontSize, bl, it } = caret ?? runStyleOf(look);
    const setFontSize = () => setContext((ctx) => notYet(ctx, 'Font size'));

    // The row folds from its right end as the bar narrows, as the Docs bar does, so its order is its priority order.
    // Each breakpoint is the bar width at which a part fits beside the menus, measured with the font picker showing
    // its widest font.
    return (
        <div className="hidden @[1000px]:flex items-center gap-0.5" role="toolbar" aria-label="Formatting">
            <FontPicker
                value={fontName}
                onCloseAutoFocus={refocusCellEditor}
                onChange={() => setContext((ctx) => notYet(ctx, 'Fonts'))}
            />

            <ToolbarSeparator />

            {/* The size box hands the focus back as it blurs on Enter or Escape, with nowhere else to go. */}
            <div
                onBlur={(e) => {
                    if (!e.relatedTarget) refocusCellEditor(e.nativeEvent);
                }}
            >
                <FontSizeStepper value={fontSize} onChange={setFontSize} onStep={setFontSize} />
            </div>

            <ToolbarSeparator />

            <TooltipButton
                icon={Bold}
                tooltipText="Bold"
                active={bl === 1}
                preventFocusLoss
                onClick={() => setContext((ctx) => notYet(ctx, 'Bold'))}
            />
            <TooltipButton
                icon={Italic}
                tooltipText="Italic"
                active={it === 1}
                preventFocusLoss
                onClick={() => setContext((ctx) => notYet(ctx, 'Italic'))}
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
                    onChange={() => setContext((ctx) => notYet(ctx, 'Text color'))}
                />

                <ColorPickerButton
                    icon={Highlighter}
                    tooltipText="Fill color"
                    value={fillColor}
                    resetLabel="Default"
                    showSwatch
                    popoverClassName="sheet-mousedown-cancel"
                    onCloseAutoFocus={refocusCellEditor}
                    onChange={() => setContext((ctx) => notYet(ctx, 'Fill color'))}
                />
            </div>

            <div className="hidden @[1190px]:flex items-center gap-0.5">
                <ToolbarSeparator />

                <TooltipButton
                    icon={AlignLeft}
                    tooltipText="Align left"
                    active={align === 'left'}
                    preventFocusLoss
                    onClick={() => setContext((ctx) => notYet(ctx, 'Alignment'))}
                />
                <TooltipButton
                    icon={AlignCenter}
                    tooltipText="Align center"
                    active={align === 'center'}
                    preventFocusLoss
                    onClick={() => setContext((ctx) => notYet(ctx, 'Alignment'))}
                />
                <TooltipButton
                    icon={AlignRight}
                    tooltipText="Align right"
                    active={align === 'right'}
                    preventFocusLoss
                    onClick={() => setContext((ctx) => notYet(ctx, 'Alignment'))}
                />
            </div>
        </div>
    );
}
