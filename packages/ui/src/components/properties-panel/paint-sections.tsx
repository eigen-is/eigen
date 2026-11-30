// The paint rows every drawn object shares: the fill and its hatch, the stroke and the sketch, and the width and
// corners rows other sections reuse. A host such as the canvas panel merges each row across its selection, and one
// such as a doc's chart panel shows them for one chart, where they paint its chart area. Each host titles the fill and
// the stroke and writes what a row hands back to its own store.

import { MAX_SKETCH_POINTS } from '@workspace/lib/charts';
import type { Fill, FillPaint } from '@workspace/lib/types/background';
import type { ChartLook } from '@workspace/lib/types/chart';
import type { Corners, FillStyle, StrokeStyle } from '@workspace/lib/vector';
import { isTransparentFill, parseFill, round, TRANSPARENT_FILL } from '@workspace/lib/vector';
import type { ReactNode } from 'react';
import { BackgroundFillBlock } from './background-fill-block';
import { ColorRow } from './color-row';
import { MergedNumberInput } from './merged-number-input';
import { MergedSelect, numToStr } from './merged-select';
import type { MergedValue } from './merged-value';
import { isMixed } from './merged-value';
import { PropertyRow, PropertySection } from './properties-panel';

// Discrete presets, the Excalidraw constants: roughness 0/1/2.
const ROUGHNESS_OPTIONS: { value: string; label: string }[] = [
    { value: '0', label: 'Architect' },
    { value: '1', label: 'Artist' },
    { value: '2', label: 'Cartoonist' },
];
const STROKE_STYLE_OPTIONS: { value: StrokeStyle; label: string }[] = [
    { value: 'solid', label: 'Solid' },
    { value: 'dashed', label: 'Dashed' },
    { value: 'dotted', label: 'Dotted' },
];
export const FILL_STYLE_OPTIONS: { value: FillStyle; label: string }[] = [
    { value: 'solid', label: 'Solid' },
    { value: 'hachure', label: 'Hachure' },
    { value: 'cross-hatch', label: 'Cross-hatch' },
    { value: 'zigzag', label: 'Zigzag' },
];
// The box kinds' corners. A shaft's curvature is a different question, so it has a row of its own.
const CORNERS_OPTIONS: { value: Corners; label: string }[] = [
    { value: 'straight', label: 'Straight' },
    { value: 'curved', label: 'Curved' },
    { value: 'round', label: 'Round' },
];

type PaintSectionsProps = {
    // The stored fill; undefined leaves the Fill section out.
    fill?: MergedValue<string>;
    // The fill's hatch half; undefined leaves its row out.
    fillStyle?: MergedValue<FillStyle>;
    // A chart's fill and stroke are its background and border.
    fillTitle?: string;
    strokeTitle?: string;
    strokeColor: MergedValue<string>;
    strokeWidth: MergedValue<number>;
    // undefined leaves the dash row out.
    strokeStyle?: MergedValue<StrokeStyle>;
    strokeOptional: boolean;
    roughness: MergedValue<number>;
    // The chart has more points than the sketch draws.
    sketchCapped?: boolean;
    // The two halves of the fill are written apart, so each write keeps the other half of each fill.
    onFill: (next: (fill: Fill) => Fill) => void;
    onChange: (patch: Partial<ChartLook>) => void;
    // The host's rows between Stroke and Sketch, such as a Shape section.
    children?: ReactNode;
};

export function PaintSections({
    fill,
    fillStyle,
    fillTitle = 'Fill',
    strokeTitle = 'Stroke',
    strokeColor,
    strokeWidth,
    strokeStyle,
    strokeOptional,
    roughness,
    sketchCapped = false,
    onFill,
    onChange,
    children,
}: PaintSectionsProps) {
    // A transparent solid is "no fill", which is BackgroundFillBlock's `null`.
    const parsedFill = typeof fill === 'string' && !isMixed(fill) ? parseFill(fill) : null;
    const fillValue = parsedFill && !isTransparentFill(parsedFill) ? parsedFill : null;
    return (
        <>
            {fill !== undefined && (
                <BackgroundFillBlock
                    title={fillTitle}
                    value={fillValue}
                    mixed={isMixed(fill)}
                    onChange={(next) => {
                        const paint: FillPaint = next === null || next.type === 'image' ? TRANSPARENT_FILL : next;
                        onFill((current) => ({ ...paint, style: current.style }));
                    }}
                    allowedTypes={['solid', 'gradient']}
                >
                    {fillStyle !== undefined && (
                        <PropertyRow label="Style">
                            <MergedSelect
                                value={fillStyle}
                                onChange={(style) => onFill((current) => ({ ...current, style }))}
                                options={FILL_STYLE_OPTIONS}
                            />
                        </PropertyRow>
                    )}
                </BackgroundFillBlock>
            )}

            <PropertySection title={strokeTitle}>
                <StrokeRows
                    color={strokeColor}
                    width={strokeWidth}
                    style={strokeStyle}
                    allowNone={strokeOptional}
                    onColor={(c) => onChange({ strokeColor: c })}
                    onWidth={(v) => onChange({ strokeWidth: v })}
                    onStyle={(v) => onChange({ strokeStyle: v })}
                />
            </PropertySection>

            {children}

            <PropertySection title="Sketch">
                <PropertyRow label="Style">
                    <MergedSelect
                        value={numToStr(roughness)}
                        onChange={(v) => onChange({ roughness: Number(v) })}
                        options={ROUGHNESS_OPTIONS}
                    />
                </PropertyRow>
                {sketchCapped && (
                    <p className="text-xs text-muted-foreground">
                        Past {MAX_SKETCH_POINTS} points the data draws without the sketch; the axes and legend keep it.
                    </p>
                )}
            </PropertySection>
        </>
    );
}

type StrokeRowsProps = {
    color: MergedValue<string>;
    width: MergedValue<number>;
    // undefined leaves the dash row out.
    style?: MergedValue<StrokeStyle>;
    // Offer a None color, where the object keeps a body without the line.
    allowNone?: boolean;
    onColor: (color: string) => void;
    onWidth: (width: number) => void;
    onStyle: (style: StrokeStyle) => void;
};

// A line's color, width and dash.
export function StrokeRows({ color, width, style, allowNone = false, onColor, onWidth, onStyle }: StrokeRowsProps) {
    return (
        <>
            <ColorRow label="Color" value={color} onChange={onColor} allowNone={allowNone} />
            <WidthRow label="Width" value={width} onChange={onWidth} />
            {style !== undefined && (
                <PropertyRow label="Style">
                    <MergedSelect value={style} onChange={onStyle} options={STROKE_STYLE_OPTIONS} />
                </PropertyRow>
            )}
        </>
    );
}

type WidthRowProps = {
    label: string;
    // Any px, as a pptx's 1 pt line stores 2.67 on a 10 in deck: shown to the hundredth, stored as typed.
    value: MergedValue<number>;
    onChange: (width: number) => void;
};

export function WidthRow({ label, value, onChange }: WidthRowProps) {
    return (
        <PropertyRow label={label}>
            <MergedNumberInput
                value={typeof value === 'number' ? round(value) : value}
                onChange={onChange}
                step={1}
                min={0}
                max={100}
            />
        </PropertyRow>
    );
}

type CornersRowProps = {
    value: MergedValue<Corners>;
    onChange: (corners: Corners) => void;
};

export function CornersRow({ value, onChange }: CornersRowProps) {
    return (
        <PropertyRow label="Corners">
            <MergedSelect value={value} onChange={onChange} options={CORNERS_OPTIONS} />
        </PropertyRow>
    );
}
