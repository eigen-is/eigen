// The page size part of a Page setup dialog, such as Docs': the orientation, a list of named sizes, and Width and
// Height in centimeters while the size is Custom. Sizes go in and out in mm. The dialog holds the size and refuses
// Apply with isPageSizeInRange; the block holds what is typed and shows what is wrong with it.

import { cmText, readCm } from '@workspace/lib/docs/eigendoc';
import { useId, useState } from 'react';
import { CmInput } from './cm-input';
import { Field, FieldError, FieldLabel, FieldLegend, FieldSet } from './field';
import { Label } from './label';
import { OptionSelect } from './option-select';
import { RadioGroup, RadioGroupItem } from './radio-group';

type PageSize = { width: number; height: number };
type PagePreset = PageSize & { name: string };

type PageSizeFieldsProps = {
    label: string;
    size: PageSize;
    // A side whose field holds no number is NaN.
    onSizeChange: (size: PageSize) => void;
    presets: readonly PagePreset[];
    min: number;
    max: number;
    disabled?: boolean;
};

const CUSTOM = 'Custom';

const SIDE_FIELDS = [
    { side: 'width', name: 'Width' },
    { side: 'height', name: 'Height' },
] as const;

export function PageSizeFields({ label, size, onSizeChange, presets, min, max, disabled }: PageSizeFieldsProps) {
    // Set once the user picks Custom or types a side, so typing past a preset's exact size doesn't snap to it.
    const [typed, setTyped] = useState<{ width?: string; height?: string } | null>(null);
    const id = useId();

    const landscape = size.width > size.height;
    const shown = typed ? CUSTOM : (matchPreset(size, presets)?.name ?? CUSTOM);

    return (
        <div className="flex flex-col gap-6">
            <FieldSet>
                <FieldLegend>Orientation</FieldLegend>
                <RadioGroup
                    value={landscape ? 'landscape' : 'portrait'}
                    onValueChange={(value) => {
                        setTyped(typed && {});
                        onSizeChange(turned(size, value === 'landscape'));
                    }}
                    disabled={disabled}
                >
                    <div className="flex items-center gap-2">
                        <RadioGroupItem value="portrait" id={`${id}-portrait`} />
                        <Label htmlFor={`${id}-portrait`}>Portrait</Label>
                    </div>
                    <div className="flex items-center gap-2">
                        <RadioGroupItem value="landscape" id={`${id}-landscape`} />
                        <Label htmlFor={`${id}-landscape`}>Landscape</Label>
                    </div>
                </RadioGroup>
            </FieldSet>

            <Field>
                <FieldLabel htmlFor={`${id}-size`}>{label}</FieldLabel>
                <OptionSelect
                    id={`${id}-size`}
                    value={shown}
                    onChange={(name) => {
                        const preset = presets.find((p) => p.name === name);
                        setTyped(preset ? null : {});
                        if (preset) onSizeChange(turned(preset, landscape));
                    }}
                    options={[
                        ...presets.map((preset) => ({ value: preset.name, label: presetLabel(preset) })),
                        { value: CUSTOM, label: CUSTOM },
                    ]}
                    disabled={disabled}
                    className="w-full"
                />
            </Field>

            {shown === CUSTOM && (
                <FieldSet className="gap-3">
                    <FieldLegend>Custom size (centimeters)</FieldLegend>
                    {SIDE_FIELDS.map(({ side, name }) => (
                        <Field key={side} orientation="horizontal">
                            <FieldLabel htmlFor={`${id}-${side}`}>{name}</FieldLabel>
                            <CmInput
                                id={`${id}-${side}`}
                                value={typed?.[side] ?? sideText(size[side])}
                                onValueChange={(text) => {
                                    setTyped({ ...typed, [side]: text });
                                    onSizeChange({ ...size, [side]: readCm(text) });
                                }}
                                disabled={disabled}
                                invalid={!isSideInRange(size[side], min, max)}
                                errorId={`${id}-error`}
                            />
                        </Field>
                    ))}
                    {!isPageSizeInRange(size, min, max) && (
                        <FieldError id={`${id}-error`}>
                            Width and height must be {cmText(min, 2)} to {cmText(max, 2)} cm.
                        </FieldError>
                    )}
                </FieldSet>
            )}
        </div>
    );
}

export function isPageSizeInRange({ width, height }: PageSize, min: number, max: number): boolean {
    return isSideInRange(width, min, max) && isSideInRange(height, min, max);
}

// A bound turned from pt into mm is a float off the same length typed in cm.
const FLOAT_SLACK_MM = 1e-6;

const isSideInRange = (mm: number, min: number, max: number) =>
    mm >= min - FLOAT_SLACK_MM && mm <= max + FLOAT_SLACK_MM;

// The preset a page is cut from, either way round. Within 1 mm, because Word stores the page in twips. Of two that
// match, the later one: Slides lists its screen shapes before the papers.
function matchPreset({ width, height }: PageSize, presets: readonly PagePreset[]): PagePreset | undefined {
    const near = (a: number, b: number) => Math.abs(a - b) <= 1;
    return presets.findLast(
        (preset) =>
            (near(width, preset.width) && near(height, preset.height)) ||
            (near(width, preset.height) && near(height, preset.width)),
    );
}

const turned = ({ width, height }: PageSize, landscape: boolean): PageSize =>
    width > height === landscape ? { width, height } : { width: height, height: width };

const presetLabel = ({ name, width, height }: PagePreset) =>
    `${name} (${(width / 10).toFixed(1)} cm × ${(height / 10).toFixed(1)} cm)`;

const sideText = (mm: number) => (Number.isNaN(mm) ? '' : cmText(mm, 2));
