// The Docs Image panel for the selected picture: its size, where it sits on the page and its caption, its alt text, and
// Replace image. It writes through the editor that holds the picture, the body's, a band's or a note's, and every
// write keeps the picture selected so the panel stays open. Its size and layout sections serve the Chart panel too.

import type { Editor } from '@tiptap/react';
import { useEditorState } from '@tiptap/react';
import type { FigureAlignment, FigureFrameAttrs, FigureLayout } from '@workspace/lib/docs/eigendoc';
import {
    cmText,
    figurePlacement,
    isPositioned,
    mmToPx,
    pxToMm,
    readCm,
    readFigureAttrs,
} from '@workspace/lib/docs/eigendoc';
import { useMediaResolver } from '@workspace/lib/drive';
import { Button } from '@workspace/ui/components/button';
import { Input } from '@workspace/ui/components/input';
import type { CoupledSize } from '@workspace/ui/components/properties-panel';
import {
    AlignmentPicker,
    CropImageButton,
    FlipRow,
    numberAtStep,
    PropertiesPanel,
    PropertyCheckbox,
    PropertyRow,
    PropertySection,
    PropertyToggle,
    ResetImageButton,
    useCoupledSize,
    useHeldGesture,
    usePropertyRowName,
} from '@workspace/ui/components/properties-panel';
import { isImeKey } from '@workspace/ui/hooks/is-ime-key';
import type { LucideIcon } from 'lucide-react';
import { BringToFront, ImagePlus, PanelLeft, PanelRight, Rows3, SendToBack } from 'lucide-react';
import { useState } from 'react';
import { pictureRatio } from './extensions/figure-crop';
import {
    figureMaxWidth,
    fitFigureSize,
    isAspectLocked,
    setAspectLocked,
    setImageLayout,
} from './extensions/figure-frame';
import { FramedPicture } from './extensions/framed-picture';
import { inBand, selectionDrawsInLine } from './extensions/positioned-figure';
import { imageActions } from './image-actions';

// The most the panel's thumbnail takes, in px, as its max-h-24 does before the picture's height is known.
const PREVIEW_HEIGHT = 96;

// A field that waits for Enter or a blur, unlike the panels' other fields, and Escape drops what was typed. A visit
// writes nothing back, so an untouched Width keeps the stored px its cm rounds.
export function FigureField({
    value,
    placeholder,
    type,
    step,
    onCommit,
}: {
    value: string;
    placeholder?: string;
    type?: 'number';
    step?: number;
    onCommit: (value: string) => void;
}) {
    const name = usePropertyRowName();
    const [draft, setDraft] = useState<{ text: string; base: string } | null>(null);
    const { undoKey } = useHeldGesture();
    const shown = step === undefined || value === '' ? value : numberAtStep(Number(value), step);
    const commit = (next: string) => {
        if (draft !== null && next !== draft.base) onCommit(next);
        setDraft(null);
    };
    return (
        <Input
            aria-label={name}
            className="h-7 text-xs"
            type={type}
            step={step}
            value={draft?.text ?? shown}
            placeholder={placeholder}
            onChange={(e) => setDraft({ text: e.target.value, base: draft?.base ?? shown })}
            onBlur={(e) => commit(e.target.value)}
            onKeyDown={(e) => {
                if (isImeKey(e.nativeEvent)) return;
                // With a draft ⌘Z is the browser's, else the document's.
                if (draft === null && undoKey(e)) return;
                if (e.key === 'Enter') commit(e.currentTarget.value);
                if (e.key === 'Escape') setDraft(null);
            }}
        />
    );
}

// A side shown in cm and stored in px, with the fraction, so a typed 8 cm reads back as 8.00.
export function CmField({ px, onCommit }: { px: number | undefined; onCommit: (px: number) => void }) {
    return (
        <div className="flex items-center gap-1.5">
            <FigureField
                type="number"
                step={0.01}
                value={px === undefined ? '' : cmText(pxToMm(px), 2)}
                onCommit={(value) => {
                    const mm = readCm(value);
                    if (Number.isFinite(mm)) onCommit(Math.max(1, mmToPx(mm)));
                }}
            />
            <span className="text-xs text-muted-foreground">cm</span>
        </div>
    );
}

// A figure's width and height as it draws. A picture or chart passes `aspect`; a text box, which has no ratio to keep,
// `autoHeight`. The host fits the size to the page and decides what it stores.
export function FigureSizeSection({
    width,
    height,
    aspect,
    autoHeight,
    onChange,
}: {
    width: number | undefined;
    height: number | undefined;
    aspect?: { locked: boolean; onLockChange: (locked: boolean) => void };
    autoHeight?: { auto: boolean; onAutoChange: (auto: boolean) => void };
    onChange: (size: CoupledSize) => void;
}) {
    const { changeWidth, changeHeight } = useCoupledSize(width, height, aspect?.locked ?? false, onChange);
    return (
        <PropertySection title="Size">
            <PropertyRow label="Width">
                <CmField px={width} onCommit={changeWidth} />
            </PropertyRow>
            <PropertyRow label="Height">
                <CmField px={height} onCommit={changeHeight} />
            </PropertyRow>
            {aspect && (
                <PropertyCheckbox
                    label="Keep aspect ratio"
                    checked={aspect.locked}
                    onCheckedChange={aspect.onLockChange}
                />
            )}
            {autoHeight && (
                <PropertyCheckbox
                    label="Grow with text"
                    checked={autoHeight.auto}
                    onCheckedChange={autoHeight.onAutoChange}
                />
            )}
        </PropertySection>
    );
}

// Each layout's name and icon, in Google's order.
const FIGURE_LAYOUT_LOOK: { layout: FigureLayout; label: string; icon: LucideIcon }[] = [
    { layout: 'block', label: 'In line', icon: Rows3 },
    { layout: 'wrap-left', label: 'Wrap left', icon: PanelLeft },
    { layout: 'wrap-right', label: 'Wrap right', icon: PanelRight },
    { layout: 'behind', label: 'Behind text', icon: SendToBack },
    { layout: 'front', label: 'In front of text', icon: BringToFront },
];

// The layouts the panel's toggles and Format › Image offer: those in the flow alone where every figure draws in line.
export const figureLayoutLooks = (inFlowOnly: boolean) =>
    FIGURE_LAYOUT_LOOK.filter(({ layout }) => !inFlowOnly || !isPositioned(layout));

// Where a figure sits in the text, with its caption, which a figure behind or in front of the text doesn't draw. A
// figure in a header or footer passes `alignOnly`, so aligning a pasted wrap puts it back on its own line.
export function FigureLayoutSection({
    layout,
    alignment,
    caption,
    alignOnly = false,
    inFlowOnly,
    onChange,
}: {
    layout: FigureLayout;
    alignment: FigureAlignment;
    caption?: string;
    alignOnly?: boolean;
    inFlowOnly: boolean;
    onChange: (attributes: FigureFrameAttrs) => void;
}) {
    return (
        <PropertySection title="Layout">
            {!alignOnly && (
                <PropertyRow label="Style">
                    <div className="flex items-center gap-1">
                        {figureLayoutLooks(inFlowOnly).map(({ layout: option, label, icon: Icon }) => (
                            <PropertyToggle
                                key={option}
                                aria-label={label}
                                title={label}
                                pressed={layout === option}
                                onPressedChange={() => onChange({ layout: option })}
                            >
                                <Icon className="h-4 w-4" />
                            </PropertyToggle>
                        ))}
                    </div>
                </PropertyRow>
            )}
            {(alignOnly || layout === 'block') && (
                <PropertyRow label="Align">
                    <AlignmentPicker
                        value={layout === 'block' ? alignment : undefined}
                        onChange={(a) =>
                            onChange(layout === 'block' ? { alignment: a } : { layout: 'block', alignment: a })
                        }
                    />
                </PropertyRow>
            )}
            {caption !== undefined && !isPositioned(layout) && (
                <PropertyRow label="Cap" aria-label="Caption">
                    <FigureField
                        value={caption}
                        placeholder="Caption"
                        onCommit={(value) => onChange({ caption: value || null })}
                    />
                </PropertyRow>
            )}
        </PropertySection>
    );
}

type FigurePropertiesPanelProps = {
    editor: Editor;
    onReplaceImage: () => void;
};

export function FigurePropertiesPanel({ editor, onReplaceImage }: FigurePropertiesPanelProps) {
    const { resolveMediaUrl } = useMediaResolver();
    // useEditor re-renders on no transaction, and a write that keeps the figure selected fires no selectionUpdate.
    const {
        cropping,
        canCrop,
        canReset,
        figure,
        width,
        height,
        stretched,
        locked,
        layout,
        alignment,
        alt,
        caption,
        inFlowOnly,
    } = useEditorState({
        editor,
        selector: ({ editor: e }) => {
            const attrs = readFigureAttrs(e.getAttributes('figure'));
            // With no height stored, the picture draws at its own ratio, which its <img> knows once loaded.
            const ratio = attrs.height ? null : pictureRatio(e.view, e.state.selection.from);
            const { cropping, canCrop, canReset } = imageActions(e);
            return {
                cropping,
                canCrop,
                canReset,
                figure: attrs,
                width: attrs.width ?? undefined,
                height: attrs.height ?? (attrs.width && ratio ? attrs.width / ratio : undefined),
                stretched: attrs.height !== null,
                locked: isAspectLocked(e.state, 'figure'),
                ...figurePlacement(attrs),
                alt: attrs.alt || '',
                caption: attrs.caption || '',
                inFlowOnly: selectionDrawsInLine(e),
            };
        },
    });
    const previewUrl = figure.mediaName ? resolveMediaUrl(figure.mediaName) : null;
    const { onCrop, onFlip, onReset } = imageActions(editor);
    const previewScale = height ? Math.min(1, PREVIEW_HEIGHT / height) : 1;

    return (
        <PropertiesPanel title="Image">
            {previewUrl && (
                <PropertySection>
                    <div className="flex justify-center rounded border overflow-hidden">
                        {width && height ? (
                            <FramedPicture
                                src={previewUrl}
                                alt=""
                                figure={figure}
                                width={width * previewScale}
                                height={height * previewScale}
                            />
                        ) : (
                            <img src={previewUrl} alt="" className="max-h-24 object-contain" />
                        )}
                    </div>
                </PropertySection>
            )}

            <FigureSizeSection
                width={width}
                height={height}
                aspect={{ locked, onLockChange: (next) => setAspectLocked(editor, 'figure', next) }}
                onChange={(size) => {
                    // Fitted before the stored side fills in, so an unlocked edit leaves the other side as it is.
                    const fitted = fitFigureSize(size, figureMaxWidth(editor, layout));
                    // A picture at its own ratio stores its width alone, so it keeps that ratio wherever it draws.
                    const asked =
                        locked && !stretched
                            ? { width: fitted.width }
                            : { width: fitted.width ?? width, height: fitted.height ?? height };
                    // A height alone would stretch the picture once a width is stored.
                    if (asked.width === undefined) return;
                    editor.commands.updateFigure(asked);
                }}
            />

            <FigureLayoutSection
                layout={layout}
                alignment={alignment}
                caption={caption}
                alignOnly={inBand(editor)}
                inFlowOnly={inFlowOnly}
                onChange={(attributes) => setImageLayout(editor, attributes)}
            />

            <PropertySection title="Image">
                <FlipRow onFlip={onFlip} />
                <PropertyRow label="Alt" aria-label="Alt text">
                    <FigureField
                        value={alt}
                        placeholder="Alt text"
                        onCommit={(value) => editor.commands.updateFigure({ alt: value || null })}
                    />
                </PropertyRow>
                <CropImageButton onCrop={onCrop} disabled={!canCrop} cropping={cropping} />
                <Button variant="outline" size="sm" className="w-full" onClick={onReplaceImage}>
                    <ImagePlus /> Replace image
                </Button>
                <ResetImageButton onReset={onReset} disabled={!canReset} />
            </PropertySection>
        </PropertiesPanel>
    );
}
