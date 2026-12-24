// The fields of a conditional format's look, which its editor shows for the rule's kind: a highlight's text style,
// text color and fill, a color scale's points, or a data bar's color. Each offers the ready looks as swatches, the one
// the rule has marked, over its parts one by one. A scale's point stands where its type says, at the lowest or highest
// value, or at a number, a percent or a percentile typed in its box as a value or a formula.

import type { RuleLook } from '@workspace/lib/sheets';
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
import type { ConditionDraft, RuleProblem, ScalePlace, ScalePointName } from '../../state';
import {
    BAR_PRESETS,
    SCALE_POINT_NAMES,
    SCALE_PRESETS,
    STYLE_PRESETS,
    scaleColors,
    withPlaceType,
    withScaleColors,
} from '../../state';
import { scaleGradient } from './rule-summary';

// The text style's toggles, with the toolbar's icons, in Google's order.
const TEXT_STYLE_TOGGLES: readonly { key: Exclude<keyof RuleLook, 'fc' | 'bg'>; label: string; icon: LucideIcon }[] = [
    { key: 'bl', label: 'Bold', icon: Bold },
    { key: 'it', label: 'Italic', icon: Italic },
    { key: 'un', label: 'Underline', icon: Underline },
    { key: 'cl', label: 'Strikethrough', icon: Strikethrough },
];

type StyleFieldProps = { look: RuleLook; onChange: (look: RuleLook) => void };

export function StyleField({ look, onChange }: StyleFieldProps) {
    const { fc, bg, ...style } = look;
    return (
        <Field>
            <FieldTitle>Style</FieldTitle>
            <PresetSwatches
                label="Style"
                className="grid-cols-6"
                presets={STYLE_PRESETS}
                isPicked={(preset) => preset.look.fc === fc && preset.look.bg === bg}
                lookOf={(preset) => ({ color: preset.look.fc, backgroundColor: preset.look.bg })}
                text="Ab"
                onPick={(preset) => onChange({ ...style, ...preset.look })}
            />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <ToggleGroup
                    type="multiple"
                    aria-label="Text style"
                    spacing={1}
                    value={TEXT_STYLE_TOGGLES.filter(({ key }) => look[key]).map(({ key }) => key)}
                    onValueChange={(on) => {
                        const next: RuleLook = { ...(fc && { fc }), ...(bg && { bg }) };
                        for (const { key } of TEXT_STYLE_TOGGLES) if (on.includes(key)) next[key] = 1;
                        onChange(next);
                    }}
                >
                    {TEXT_STYLE_TOGGLES.map(({ key, label, icon: Icon }) => (
                        <ToggleGroupItem key={key} value={key} aria-label={label} title={label} className="px-2">
                            <Icon />
                        </ToggleGroupItem>
                    ))}
                </ToggleGroup>
                <ColorChoice
                    label="Text color"
                    value={fc}
                    onChange={(color) => onChange({ ...style, ...(bg && { bg }), ...(color && { fc: color }) })}
                    allowNone
                />
                <ColorChoice
                    label="Fill"
                    value={bg}
                    onChange={(color) => onChange({ ...style, ...(fc && { fc }), ...(color && { bg: color }) })}
                    allowNone
                />
            </div>
        </Field>
    );
}

type PointType = ScalePlace['type'];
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
    draft: ConditionDraft;
    onChange: (change: Partial<ConditionDraft>) => void;
    problem?: RuleProblem;
};

export function ScaleField({ draft, onChange, problem }: ScaleFieldProps) {
    const colors = scaleColors(draft);
    return (
        <>
            <Field>
                <div className="flex items-center justify-between">
                    <FieldTitle>Colors</FieldTitle>
                    <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => onChange(withScaleColors(draft, colors.toReversed()))}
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
                    onPick={(preset) => onChange(withScaleColors(draft, preset.colors))}
                />
            </Field>
            {SCALE_POINT_NAMES.map((name, at) => (
                <PointField
                    key={name}
                    name={name}
                    place={draft[name]}
                    color={draft.colors[at]}
                    onPlaceChange={(place) => onChange({ [name]: place })}
                    onColorChange={(color) => onChange({ colors: draft.colors.with(at, color) })}
                    problem={problem?.field === name ? problem.message : undefined}
                />
            ))}
        </>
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

type PointFieldProps = {
    name: ScalePointName;
    place: ScalePlace;
    color: string;
    onPlaceChange: (place: ScalePlace) => void;
    onColorChange: (color: string) => void;
    problem?: string;
};

// One point of a scale: its type, the value the type takes, and its color. A wrong value shows its problem at once, and
// an empty one once Done was pressed.
function PointField({ name, place, color, onPlaceChange, onColorChange, problem }: PointFieldProps) {
    const id = useId();
    const submitted = useFormSubmitted();
    const { type, value } = place;
    const label = upperFirst(name);
    const error = (submitted || value !== '') && problem;
    const errorId = `${id}-error`;
    return (
        <Field>
            <FieldLabel htmlFor={id}>{label}</FieldLabel>
            <div className="flex items-center gap-2">
                <OptionSelect
                    id={id}
                    className="min-w-0 flex-1"
                    value={type}
                    onChange={(picked) => onPlaceChange(withPlaceType(place, picked))}
                    options={POINT_TYPES[name]}
                />
                {VALUE_TYPES.some((option) => option.value === type) && (
                    <Input
                        {...NO_AUTOFILL}
                        className="min-w-0 flex-1"
                        spellCheck={false}
                        aria-label={`${label} value`}
                        aria-invalid={!!error || undefined}
                        aria-describedby={error ? errorId : undefined}
                        value={value}
                        onChange={(event) => onPlaceChange({ type, value: event.target.value })}
                    />
                )}
                <div className="w-10 shrink-0">
                    {type !== 'none' && (
                        <ColorPickerSwatch
                            aria-label={`${label} color`}
                            value={color}
                            className="h-6 w-10"
                            onChange={onColorChange}
                        />
                    )}
                </div>
            </div>
            {error && <FieldError id={errorId}>{error}</FieldError>}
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
                    className="eigen-paper h-7 min-w-0 border bg-background px-0 text-xs data-[state=on]:bg-background data-[state=on]:ring-2 data-[state=on]:ring-ring data-[state=on]:ring-offset-1"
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
    value: string | undefined;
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
