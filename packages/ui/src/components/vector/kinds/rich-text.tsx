// Rich text's UI for every element that holds text, such as a text box or a closed shape: the in-place editor the
// canvas mounts inside the element's own layer, and the panel's typography rows. It is the one place that decides how
// text looks, so no two hosts drift. The box's background and border are the generic Fill and Stroke rows; this
// section is the text itself.

import type { Editor } from '@tiptap/react';
import { sanitizeToLightEditorHtml } from '@workspace/lib/html-dom';
import type { VectorElementPatch, VectorTextualElement } from '@workspace/lib/vector';
import { isTextual, RICH_TEXT_CLASS, richTextCssText, round, slidePtToPx, slidePxToPt } from '@workspace/lib/vector';
import { LightEditor } from '@workspace/ui/components/editor/light-editor';
import {
    AlignmentPicker,
    ColorRow,
    FontRow,
    FontSizeRow,
    getMergedValue,
    isMixed,
    MergedNumberInput,
    PropertyRow,
    PropertySection,
    PropertyToggle,
} from '@workspace/ui/components/properties-panel';
import {
    AlignJustify,
    AlignVerticalJustifyCenter,
    AlignVerticalJustifyEnd,
    AlignVerticalJustifyStart,
    Bold,
    Italic,
    Strikethrough,
    Underline,
} from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KindPanelSectionProps } from './index';

type InPlaceEditorProps = {
    element: VectorTextualElement;
    onChange: (fields: VectorElementPatch) => void;
    onExit: () => void;
};

// The box the user types in takes the renderer's own CSS string, through setAttribute as React's `style` prop takes only
// an object. Every keystroke writes `html` straight through, so peers see it live and the session is one undo step.
export function RichTextInPlaceEditor({ element, onChange, onExit }: InPlaceEditorProps) {
    const boxRef = useRef<HTMLDivElement>(null);
    const editorRef = useRef<Editor | null>(null);
    const [toolbarParent] = useState(() => document.createElement('div'));
    const css = richTextCssText(element);
    // LightEditor reads `content` once, while the parent renders on every keystroke, so it is sanitized once. Any peer
    // may have written it, and a session would store it again as trusted markup.
    const initialHtml = useMemo(() => sanitizeToLightEditorHtml(element.html), []);
    // A layout effect, or the text would flash in the app's font as the session opens.
    useLayoutEffect(() => {
        boxRef.current?.setAttribute('style', css);
    }, [css]);
    // On the page, as the layer's scale and rotation would draw the toolbar small and turned. In a box of its own, as the
    // toolbar stays while the focus is anywhere in its parent.
    useLayoutEffect(() => {
        toolbarParent.className = 'absolute top-0 left-0 z-50';
        document.body.append(toolbarParent);
        return () => toolbarParent.remove();
    }, [toolbarParent]);

    return (
        <div
            ref={boxRef}
            // Positioned, so the box stacks over the layer's absolute backdrop whatever the editor renders.
            className="relative pointer-events-auto"
            // The canvas hit-tests on its container, and a double-click there would open a second session over this one.
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            // The text may not fill the box. A press beside it would move the focus to the canvas and end the typing, so
            // it puts the caret at the end instead.
            onMouseDown={(e) => {
                if (e.button !== 0) return;
                const editor = editorRef.current;
                const text = editor?.view.dom;
                if (editor && text && e.target instanceof Node && e.target !== text && e.target.contains(text)) {
                    e.preventDefault();
                    editor.commands.focus('end');
                }
            }}
            onKeyDown={(e) => {
                // Claimed here, so the canvas's own document listener doesn't also deselect.
                if (e.key === 'Escape') {
                    e.stopPropagation();
                    onExit();
                }
            }}
        >
            <LightEditor
                content={initialHtml}
                onChange={(html) => onChange({ html })}
                proseStyle={false}
                // The painted body's class, for the rules an inline style can't reach, such as list markers, so both boxes
                // measure one height.
                className={`${RICH_TEXT_CLASS} break-words`}
                containerClassName="relative flex flex-col w-full"
                toolbarParent={toolbarParent}
                onReady={({ editor }) => {
                    editorRef.current = editor;
                    editor.chain().focus('end').run();
                }}
            />
        </div>
    );
}

export function RichTextPanelSection({ elements, slideWidth, onChange, onChangeEach }: KindPanelSectionProps) {
    // The panel mounts this section only when every selected element holds text, so this only narrows.
    const boxes = elements.filter(isTextual);
    const fontFamily = getMergedValue(boxes, (el) => el.fontFamily);
    const fontWeight = getMergedValue(boxes, (el) => el.fontWeight);
    const fontStyle = getMergedValue(boxes, (el) => el.fontStyle);
    const textDecoration = getMergedValue(boxes, (el) => el.textDecoration);
    const textAlign = getMergedValue(boxes, (el) => el.textAlign);
    const verticalAlign = getMergedValue(boxes, (el) => el.verticalAlign);
    const color = getMergedValue(boxes, (el) => el.color);
    // A deck's tracking shows in pt, as its font size does and pptx writes it; a drawing's in px. Shown to the
    // hundredth, stored as typed: a deck's range is a drawing's in px.
    const shownSpacing = (px: number) => round(slideWidth === undefined ? px : slidePxToPt(px, slideWidth));
    const letterSpacing = getMergedValue(boxes, (el) => shownSpacing(el.letterSpacing));
    const lineHeight = getMergedValue(boxes, (el) => el.lineHeight);
    const padding = getMergedValue(boxes, (el) => el.padding);

    return (
        <>
            <PropertySection title="Text">
                <FontRow value={fontFamily} onChange={(f) => onChange({ fontFamily: f })} />
                <FontSizeRow
                    sizes={boxes.map((el) => el.fontSize)}
                    slideWidth={slideWidth}
                    onChange={(size) => onChangeEach((el) => (isTextual(el) ? { fontSize: size(el.fontSize) } : {}))}
                />
                <ColorRow
                    label="Color"
                    aria-label="Text color"
                    value={color}
                    onChange={(c) => onChange({ color: c })}
                />
                <PropertyRow label="Style">
                    <div className="flex items-center gap-1">
                        <PropertyToggle
                            aria-label="Bold"
                            pressed={fontWeight === 'bold'}
                            onPressedChange={(p) => onChange({ fontWeight: p ? 'bold' : 'normal' })}
                            data-mixed={isMixed(fontWeight) ? '' : undefined}
                        >
                            <Bold className="h-4 w-4" />
                        </PropertyToggle>
                        <PropertyToggle
                            aria-label="Italic"
                            pressed={fontStyle === 'italic'}
                            onPressedChange={(p) => onChange({ fontStyle: p ? 'italic' : 'normal' })}
                            data-mixed={isMixed(fontStyle) ? '' : undefined}
                        >
                            <Italic className="h-4 w-4" />
                        </PropertyToggle>
                        <PropertyToggle
                            aria-label="Underline"
                            pressed={textDecoration === 'underline'}
                            onPressedChange={(p) => onChange({ textDecoration: p ? 'underline' : 'none' })}
                            data-mixed={isMixed(textDecoration) ? '' : undefined}
                        >
                            <Underline className="h-4 w-4" />
                        </PropertyToggle>
                        <PropertyToggle
                            aria-label="Strikethrough"
                            pressed={textDecoration === 'line-through'}
                            onPressedChange={(p) => onChange({ textDecoration: p ? 'line-through' : 'none' })}
                        >
                            <Strikethrough className="h-4 w-4" />
                        </PropertyToggle>
                    </div>
                </PropertyRow>
                <PropertyRow label="Align">
                    <div className="flex items-center gap-1">
                        <AlignmentPicker
                            value={isMixed(textAlign) || textAlign === 'justify' ? undefined : textAlign}
                            onChange={(a) => onChange({ textAlign: a })}
                        />
                        {/* AlignmentPicker only handles left/center/right, so justify stays inline. */}
                        <PropertyToggle
                            aria-label="Justify"
                            pressed={textAlign === 'justify'}
                            onPressedChange={() => onChange({ textAlign: 'justify' })}
                        >
                            <AlignJustify className="h-4 w-4" />
                        </PropertyToggle>
                    </div>
                </PropertyRow>
                <PropertyRow label="Vertical">
                    <div className="flex items-center gap-1">
                        <PropertyToggle
                            aria-label="Align top"
                            pressed={verticalAlign === 'top'}
                            onPressedChange={() => onChange({ verticalAlign: 'top' })}
                        >
                            <AlignVerticalJustifyStart className="h-4 w-4" />
                        </PropertyToggle>
                        <PropertyToggle
                            aria-label="Align middle"
                            pressed={verticalAlign === 'center'}
                            onPressedChange={() => onChange({ verticalAlign: 'center' })}
                        >
                            <AlignVerticalJustifyCenter className="h-4 w-4" />
                        </PropertyToggle>
                        <PropertyToggle
                            aria-label="Align bottom"
                            pressed={verticalAlign === 'bottom'}
                            onPressedChange={() => onChange({ verticalAlign: 'bottom' })}
                        >
                            <AlignVerticalJustifyEnd className="h-4 w-4" />
                        </PropertyToggle>
                    </div>
                </PropertyRow>
            </PropertySection>

            <PropertySection title="Spacing">
                <PropertyRow label="Letter" aria-label="Letter spacing">
                    <MergedNumberInput
                        value={letterSpacing}
                        onChange={(v) =>
                            onChange({ letterSpacing: slideWidth === undefined ? v : slidePtToPx(v, slideWidth) })
                        }
                        step={0.5}
                        min={shownSpacing(-10)}
                        max={shownSpacing(50)}
                    />
                </PropertyRow>
                <PropertyRow label="Line" aria-label="Line height">
                    <MergedNumberInput
                        value={lineHeight}
                        onChange={(v) => onChange({ lineHeight: v })}
                        step={0.1}
                        min={0.5}
                        max={5}
                    />
                </PropertyRow>
                <PropertyRow label="Padding">
                    <MergedNumberInput
                        value={padding}
                        onChange={(v) => onChange({ padding: v })}
                        step={1}
                        min={0}
                        max={200}
                    />
                </PropertyRow>
            </PropertySection>
        </>
    );
}
