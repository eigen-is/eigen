// The owner's Appearance settings, how this server looks to everyone: the name and logo its wordmark shows, an accent
// color, the corners and the sizes of the bars and gutters on a computer and on a phone, and CSS of the owner's own for
// the rest. Changes collect in a draft on a PageForm and save together through the server-settings hooks. The
// Appearance route shows it.

import {
    APPEARANCE_SIZE_KEYS,
    APPEARANCE_SIZES,
    BRAND_NAME_MAX_LENGTH,
    CUSTOM_CSS_MAX_LENGTH,
    RADIUS_DEFAULT,
    RADIUS_MAX,
} from '@workspace/lib/constants/appearance';
import { readHexColor } from '@workspace/lib/constants/colors';
import { useUpdateServerSettings } from '@workspace/lib/settings';
import type { AppearanceSizes, ServerAppearance } from '@workspace/lib/types/settings';
import { wholeNumberProblem } from '@workspace/lib/validation';
import { Field, FieldDescription, FieldLabel } from '@workspace/ui/components/field';
import { PageForm, SettingsRows, SettingsSection, SwitchRow } from '@workspace/ui/components/layout/app';
import { ColorPickerSwatch, IDENTITY_COLORS } from '@workspace/ui/components/media';
import { NumberField } from '@workspace/ui/components/number-field';
import { TextField } from '@workspace/ui/components/text-field';
import { Textarea } from '@workspace/ui/components/textarea';
import { useId } from 'react';
import { usePageDraft } from './hooks/use-page-draft';
import { LogoField } from './logo-field';
import { ServerSettingsLoaded } from './server-settings-loaded';

const CSS_EXAMPLE = `.app-topbar { background: #fdf6e3; }

@media (max-width: 768px) {
    .app-toolbar { border-bottom: none; }
}`;

export function AppearanceSettingsPage() {
    return (
        <ServerSettingsLoaded>
            {(settings) => <AppearanceSettingsForm appearance={settings.appearance} />}
        </ServerSettingsLoaded>
    );
}

function AppearanceSettingsForm({ appearance }: { appearance: ServerAppearance }) {
    const cssId = useId();
    const updateSettings = useUpdateServerSettings();
    const { draft, setDraft, current, changed, reset } = usePageDraft(appearance, (loaded, patch) => ({
        ...loaded,
        ...patch,
        computer: { ...loaded.computer, ...patch.computer },
        phone: { ...loaded.phone, ...patch.phone },
    }));

    const update = (patch: Partial<ServerAppearance>) => setDraft((prev) => ({ ...prev, ...patch }));
    const colorProblem =
        current.accentColor !== '' && !readHexColor(current.accentColor) && 'Use a color such as #2b7fff';
    const radiusProblem = sizeProblem(current.radius, 0, RADIUS_MAX);

    const handleSave = async () => {
        if (colorProblem || radiusProblem || hasProblem(current.computer) || hasProblem(current.phone)) return false;
        await updateSettings.mutateAsync({ appearance: { ...draft, name: draft.name?.trim() } });
        reset();
    };

    return (
        <PageForm changed={changed} onSubmit={handleSave} onReset={reset}>
            <SettingsSection
                title="Name and logo"
                description="Shown instead of eigen in the top bar, on the sign-in pages and on the start page."
            >
                <SettingsRows>
                    <TextField
                        label="Name"
                        placeholder="eigen"
                        maxLength={BRAND_NAME_MAX_LENGTH}
                        value={current.name}
                        onChange={(name) => update({ name })}
                    />
                    <LogoField logo={current.logo} onChange={(logo) => update({ logo })} />
                </SettingsRows>
            </SettingsSection>

            <SettingsSection title="Colors">
                <SettingsRows>
                    <TextField
                        label="Accent color"
                        description="For buttons, switches and the selected page. A color that is hard to see is made a little darker, or lighter in the dark theme."
                        placeholder="None"
                        value={current.accentColor}
                        onChange={(accentColor) => update({ accentColor: accentColor.trim() })}
                        problem={colorProblem}
                        addon={
                            <ColorPickerSwatch
                                value={current.accentColor}
                                onChange={(accentColor) => update({ accentColor })}
                                colors={IDENTITY_COLORS}
                                allowNone
                                className="size-6 rounded-sm"
                                aria-label="Pick an accent color"
                            />
                        }
                    />
                    <SwitchRow
                        label="Use it for every app"
                        description="Every app wears the accent color instead of a color of its own."
                        checked={current.accentInApps}
                        onChange={(accentInApps) => update({ accentInApps })}
                    />
                </SettingsRows>
            </SettingsSection>

            <SettingsSection title="Shape">
                <SettingsRows>
                    <NumberField
                        label="Round corners"
                        description="Of buttons, fields, menus and dialogs, in pixels."
                        min={0}
                        max={RADIUS_MAX}
                        placeholder={String(RADIUS_DEFAULT)}
                        value={current.radius ?? Number.NaN}
                        onChange={(radius) => update({ radius: sizeOf(radius) })}
                        problem={radiusProblem}
                    />
                    <SwitchRow
                        label="Line under the top bar"
                        description="Parts the top bar from the page under it."
                        checked={current.topbarLine}
                        onChange={(topbarLine) => update({ topbarLine })}
                    />
                </SettingsRows>
            </SettingsSection>

            <SettingsSection
                title="Sizes on a computer"
                description="In pixels, for tablets too. An empty box keeps Eigen's own size."
            >
                <SizeRows
                    screen="computer"
                    sizes={current.computer}
                    onChange={(size) => update({ computer: { ...current.computer, ...size } })}
                />
            </SettingsSection>

            <SettingsSection
                title="Sizes on a phone"
                description="In pixels, for screens up to 768 wide. An empty box keeps Eigen's own size."
            >
                <SizeRows
                    screen="phone"
                    sizes={current.phone}
                    onChange={(size) => update({ phone: { ...current.phone, ...size } })}
                />
            </SettingsSection>

            <SettingsSection title="Custom CSS">
                <Field>
                    <FieldLabel htmlFor={cssId} className="sr-only">
                        Custom CSS
                    </FieldLabel>
                    <FieldDescription id={`${cssId}-description`}>
                        For anything the settings above don't have. It wins over Eigen's own styles in every app but
                        Admin, so you can always come back here to undo it. An update of Eigen may change what a rule
                        does.
                    </FieldDescription>
                    <Textarea
                        id={cssId}
                        aria-describedby={`${cssId}-description`}
                        className="min-h-48 font-mono md:text-xs"
                        spellCheck={false}
                        placeholder={CSS_EXAMPLE}
                        maxLength={CUSTOM_CSS_MAX_LENGTH}
                        value={current.css}
                        onChange={(event) => update({ css: event.target.value })}
                    />
                </Field>
            </SettingsSection>
        </PageForm>
    );
}

type SizeRowsProps = {
    screen: 'computer' | 'phone';
    sizes: AppearanceSizes;
    onChange: (size: Partial<AppearanceSizes>) => void;
};

function SizeRows({ screen, sizes, onChange }: SizeRowsProps) {
    return (
        <SettingsRows>
            {APPEARANCE_SIZE_KEYS.map((key) => {
                const { label, min, max, [screen]: own } = APPEARANCE_SIZES[key];
                return (
                    <NumberField
                        key={key}
                        label={label}
                        min={min}
                        max={max}
                        placeholder={String(own)}
                        value={sizes[key] ?? Number.NaN}
                        onChange={(size) => onChange({ [key]: sizeOf(size) })}
                        problem={sizeProblem(sizes[key], min, max)}
                    />
                );
            })}
        </SettingsRows>
    );
}

// A NumberField reads an empty box as NaN.
function sizeOf(value: number): number | null {
    return Number.isNaN(value) ? null : value;
}

function sizeProblem(size: number | null, min: number, max: number): string | false {
    return size !== null && wholeNumberProblem(size, min, max);
}

function hasProblem(sizes: AppearanceSizes): boolean {
    return APPEARANCE_SIZE_KEYS.some((key) =>
        sizeProblem(sizes[key], APPEARANCE_SIZES[key].min, APPEARANCE_SIZES[key].max),
    );
}
