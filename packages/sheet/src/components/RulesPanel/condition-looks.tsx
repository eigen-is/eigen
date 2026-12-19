// The fields of a conditional format's look, which its editor shows for the rule's kind: a highlight's text style,
// text color and fill, a color scale's points, or a data bar's color. Each offers the ready looks as swatches, the one
// the rule has marked, over its parts one by one. A scale's point stands where its type says, at the lowest or highest
// value or at a number, a percent or a percentile typed in its box.

import { Button } from '@workspace/ui/components/button';
import { Field, FieldError, FieldLabel, FieldTitle } from '@workspace/ui/components/field';
import { useFormSubmitted } from '@workspace/ui/components/form-shell';
import { Input } from '@workspace/ui/components/input';
import { ColorPickerSwatch } from '@workspace/ui/components/media';
import type { OptionSelectProps } from '@workspace/ui/components/option-select';
import { OptionSelect } from '@workspace/ui/components/option-select';
import { NO_AUTOFILL } from '@workspace/ui/components/text-field';
import { ToggleGroup, ToggleGroupItem } from '@workspace/ui/components/toggle-group';
import { cn } from '@workspace/ui/lib/utils';
import { isEqual, upperFirst } from 'es-toolkit';
import type { LucideIcon } from 'lucide-react';
import { ArrowLeftRight, Bold, Italic, Strikethrough, Underline } from 'lucide-react';
import type { CSSProperties } from 'react';
import { useId } from 'react';
import type { ConditionDraft, RuleProblem, ScalePoint, ScalePointName, TextStyle } from '../../state';
import {
    BAR_PRESETS,
    SCALE_POINT_NAMES,
    SCALE_PRESETS,
    STYLE_PRESETS,
    scaleColors,
    withScaleColors,
} from '../../state';
import { scaleGradient } from './rule-summary';

// The text style's toggles, with the toolbar's icons, in Google's order.
const TEXT_STYLE_TOGGLES: readonly { style: TextStyle; label: string; icon: LucideIcon }[] = [
    { style: 'bold', label: 'Bold', icon: Bold },
    { style: 'italic', label: 'Italic', icon: Italic },
    { style: 'underline', label: 'Underline', icon: Underline },
    { style: 'strike', label: 'Strikethrough', icon: Strikethrough },
];

type Style = Pick<ConditionDraft, 'textColor' | 'cellColor' | TextStyle>;
type StyleFieldProps = { draft: Style; onChange: (change: Partial<Style>) => void };

export function StyleField({ draft, onChange }: StyleFieldProps) {
    const { textColor, cellColor } = draft;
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
                <ToggleGroup
                    type="multiple"
                    aria-label="Text style"
                    spacing={1}
                    value={TEXT_STYLE_TOGGLES.filter(({ style }) => draft[style]).map(({ style }) => style)}
                    onValueChange={(on) =>
                        onChange({
                            bold: on.includes('bold'),
                            italic: on.includes('italic'),
                            underline: on.includes('underline'),
                            strike: on.includes('strike'),
                        })
                    }
                >
                    {TEXT_STYLE_TOGGLES.map(({ style, label, icon: Icon }) => (
                        <ToggleGroupItem key={style} value={style} aria-label={label} title={label} className="px-2">
                            <Icon />
                        </ToggleGroupItem>
                    ))}
                </ToggleGroup>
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

type PointType = ScalePoint['type'];
type PointOptions = OptionSelectProps<PointType>['options'];

const VALUE_TYPES: PointOptions = [
    { value: 'number', label: 'Number' },
    { value: 'percent', label: 'Percent' },
    { value: 'percentile', label: 'Percentile' },
];

// Google's choices for each point: an end at its extreme or a value, the midpoint none or a value.
const POINT_TYPES: Readonly<Record<ScalePointName, PointOptions>> = {
    minpoint: [{ value: 'min', label: 'Min value' }, ...VALUE_TYPES],
    midpoint: [{ value: 'none', label: 'None' }, ...VALUE_TYPES],
    maxpoint: [{ value: 'max', label: 'Max value' }, ...VALUE_TYPES],
};

type ScaleFieldProps = {
    points: readonly ScalePoint[];
    onChange: (points: readonly ScalePoint[]) => void;
    problem?: RuleProblem;
};

export function ScaleField({ points, onChange, problem }: ScaleFieldProps) {
    const id = useId();
    const submitted = useFormSubmitted();
    const colors = scaleColors(points);
    const refused = submitted && problem?.field !== 'ranges' ? problem : undefined;
    return (
        <Field>
            <div className="flex items-center justify-between">
                <FieldTitle>Colors</FieldTitle>
                <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => onChange(withScaleColors(points, colors.toReversed()))}
                >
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
                onPick={(preset) => onChange(withScaleColors(points, preset.colors))}
            />
            {points.map((point, at) => (
                <PointRow
                    key={SCALE_POINT_NAMES[at]}
                    name={SCALE_POINT_NAMES[at]}
                    point={point}
                    onChange={(change) => onChange(points.with(at, { ...point, ...change }))}
                    invalid={refused?.field === SCALE_POINT_NAMES[at]}
                    errorId={`${id}-error`}
                />
            ))}
            {refused && <FieldError id={`${id}-error`}>{refused.message}</FieldError>}
        </Field>
    );
}

type BarFieldProps = { color: string; onChange: (color: string) => void };

export function BarField({ color, onChange }: BarFieldProps) {
    return (
        <Field>
            <FieldTitle>Colors</FieldTitle>
            <PresetSwatches
                label="Colors"
                className="grid-cols-6"
                presets={BAR_PRESETS}
                isPicked={(preset) => preset.color === color}
                lookOf={(preset) => ({ backgroundColor: preset.color })}
                onPick={(preset) => onChange(preset.color)}
            />
            <div className="flex items-center">
                <ColorChoice label="Bar color" value={color} onChange={onChange} />
            </div>
        </Field>
    );
}

type PointRowProps = {
    name: ScalePointName;
    point: ScalePoint;
    onChange: (change: Partial<ScalePoint>) => void;
    invalid: boolean;
    errorId: string;
};

// One point of a scale: its type, the value the type takes, and its color.
function PointRow({ name, point: { type, value, color }, onChange, invalid, errorId }: PointRowProps) {
    const id = useId();
    const label = upperFirst(name);
    const typed = type === 'number' || type === 'percent' || type === 'percentile';
    return (
        <div className="flex items-center gap-2">
            <FieldLabel htmlFor={id} className="w-20 shrink-0 font-normal">
                {label}
            </FieldLabel>
            <OptionSelect
                id={id}
                className="min-w-0 flex-1"
                value={type}
                onChange={(picked) => onChange({ type: picked })}
                options={POINT_TYPES[name]}
            />
            {typed && (
                <Input
                    {...NO_AUTOFILL}
                    className="w-20 shrink-0"
                    inputMode="decimal"
                    aria-label={`${label} value`}
                    aria-invalid={invalid || undefined}
                    aria-describedby={invalid ? errorId : undefined}
                    spellCheck={false}
                    value={value}
                    onChange={(event) => onChange({ value: event.target.value })}
                />
            )}
            <div className="w-10 shrink-0">
                {type !== 'none' && (
                    <ColorPickerSwatch
                        aria-label={`${label} color`}
                        value={color}
                        className="h-6 w-10"
                        onChange={(picked) => onChange({ color: picked })}
                    />
                )}
            </div>
        </div>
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
