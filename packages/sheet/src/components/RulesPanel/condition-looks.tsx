// The fields of a conditional format's look, which its editor shows for the rule's kind: a highlight's text color and
// fill, a color scale's stops, or a data bar's color. Each offers the ready looks as swatches, the one the rule has
// marked, over the colors one by one.

import { Button } from '@workspace/ui/components/button';
import { Field, FieldTitle } from '@workspace/ui/components/field';
import { ColorPickerSwatch } from '@workspace/ui/components/media';
import { ToggleGroup, ToggleGroupItem } from '@workspace/ui/components/toggle-group';
import { cn } from '@workspace/ui/lib/utils';
import { isEqual } from 'es-toolkit';
import { ArrowLeftRight } from 'lucide-react';
import type { CSSProperties } from 'react';
import type { ConditionDraft } from '../../state';
import { BAR_PRESETS, SCALE_PRESETS, STYLE_PRESETS } from '../../state';
import { scaleGradient } from './rule-summary';

type Style = Pick<ConditionDraft, 'textColor' | 'cellColor'>;
type StyleFieldProps = { draft: Style; onChange: (change: Partial<Style>) => void };

export function StyleField({ draft: { textColor, cellColor }, onChange }: StyleFieldProps) {
    return (
        <Field>
            <FieldTitle>Style</FieldTitle>
            <PresetSwatches
                label="Style"
                className="grid-cols-6"
                presets={STYLE_PRESETS}
                isPicked={(preset) => preset.textColor === textColor && preset.cellColor === cellColor}
                lookOf={(preset) => ({
                    color: preset.textColor ?? undefined,
                    backgroundColor: preset.cellColor ?? undefined,
                })}
                text="Ab"
                onPick={(preset) => onChange({ textColor: preset.textColor, cellColor: preset.cellColor })}
            />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <ColorChoice
                    label="Text color"
                    value={textColor}
                    onChange={(color) => onChange({ textColor: color || null })}
                    allowNone
                />
                <ColorChoice
                    label="Fill"
                    value={cellColor}
                    onChange={(color) => onChange({ cellColor: color || null })}
                    allowNone
                />
            </div>
        </Field>
    );
}

type ColorsFieldProps = { colors: readonly string[]; onChange: (colors: readonly string[]) => void };

export function ScaleField({ colors, onChange }: ColorsFieldProps) {
    const lowest = colors.length - 1;
    const label = (at: number) => (at === 0 ? 'Highest' : at === lowest ? 'Lowest' : 'Middle');
    return (
        <Field>
            <div className="flex items-center justify-between">
                <FieldTitle>Colors</FieldTitle>
                <Button variant="ghost" size="xs" onClick={() => onChange(colors.toReversed())}>
                    <ArrowLeftRight />
                    Reverse
                </Button>
            </div>
            <PresetSwatches
                label="Colors"
                className="grid-cols-4"
                presets={SCALE_PRESETS}
                isPicked={(preset) => isEqual(preset.colors, colors)}
                lookOf={(preset) => ({ background: scaleGradient(preset.colors) })}
                onPick={(preset) => onChange(preset.colors)}
            />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                {/* Stored highest first, shown lowest first. */}
                {colors
                    .map((color, at) => (
                        <ColorChoice
                            key={label(at)}
                            label={label(at)}
                            value={color}
                            onChange={(picked) => onChange(colors.with(at, picked))}
                        />
                    ))
                    .reverse()}
            </div>
        </Field>
    );
}

export function BarField({ colors, onChange }: ColorsFieldProps) {
    return (
        <Field>
            <FieldTitle>Colors</FieldTitle>
            <PresetSwatches
                label="Colors"
                className="grid-cols-6"
                presets={BAR_PRESETS}
                isPicked={(preset) => isEqual(preset.colors, colors)}
                lookOf={({ colors: [color] }) => ({ backgroundColor: color })}
                onPick={(preset) => onChange(preset.colors)}
            />
            <div className="flex items-center">
                <ColorChoice label="Bar color" value={colors[0]} onChange={(color) => onChange([color])} />
            </div>
        </Field>
    );
}

type PresetSwatchesProps<Preset> = {
    label: string;
    className: string;
    presets: readonly Preset[];
    isPicked: (preset: Preset) => boolean;
    lookOf: (preset: Preset) => CSSProperties;
    text?: string;
    onPick: (preset: Preset) => void;
};

// The ready looks of a kind, the one the rule has marked.
function PresetSwatches<Preset extends { label: string }>({
    label,
    className,
    presets,
    isPicked,
    lookOf,
    text,
    onPick,
}: PresetSwatchesProps<Preset>) {
    return (
        <ToggleGroup
            type="single"
            aria-label={label}
            className={cn('grid w-full', className)}
            spacing={2}
            value={presets.find(isPicked)?.label ?? ''}
            onValueChange={(picked) => {
                const preset = presets.find((each) => each.label === picked);
                if (preset) onPick(preset);
            }}
        >
            {presets.map((preset) => (
                <ToggleGroupItem
                    key={preset.label}
                    value={preset.label}
                    aria-label={preset.label}
                    title={preset.label}
                    className="h-7 min-w-0 border px-0 text-xs data-[state=on]:bg-transparent data-[state=on]:ring-2 data-[state=on]:ring-ring data-[state=on]:ring-offset-1"
                    style={lookOf(preset)}
                >
                    {text}
                </ToggleGroupItem>
            ))}
        </ToggleGroup>
    );
}

type ColorChoiceProps = {
    label: string;
    value: string | null;
    onChange: (color: string) => void;
    allowNone?: boolean;
};

function ColorChoice({ label, value, ...swatch }: ColorChoiceProps) {
    return (
        <div className="flex items-center gap-2 text-sm">
            {label}
            <ColorPickerSwatch aria-label={label} value={value ?? ''} className="h-6 w-10" {...swatch} />
        </div>
    );
}
