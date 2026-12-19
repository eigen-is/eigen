// The options of a drop-down, one row each, in the validation editor, each with a swatch that picks its color from one
// row of the palette. Enter adds a row under the one typed in, pasted lines become a row each, and a row's buttons move
// or delete it, up to as many options as a rule holds. The focus stays in the rows whatever changes. While several may be picked, an option with a comma is refused under its own row
// at once, as a cell holds the picks joined by commas, and the other problems of the list show under its first option
// once Done was pressed.

import type { EigenColor } from '@workspace/lib/constants/colors';
import { eigenColor } from '@workspace/lib/constants/colors';
import type { ListOption } from '@workspace/lib/sheets';
import { MAX_LIST_OPTIONS, MAX_SHORT_TEXT } from '@workspace/lib/sheets/limits';
import { truncateText } from '@workspace/lib/validation';
import { Button } from '@workspace/ui/components/button';
import { Field, FieldDescription, FieldError, FieldTitle } from '@workspace/ui/components/field';
import { useFormSubmitted } from '@workspace/ui/components/form-shell';
import { Input } from '@workspace/ui/components/input';
import { ColorPicker } from '@workspace/ui/components/media';
import { Popover, PopoverContent, PopoverTrigger } from '@workspace/ui/components/popover';
import { NO_AUTOFILL } from '@workspace/ui/components/text-field';
import { cn, HOVER_REVEAL_CLASS } from '@workspace/ui/lib/utils';
import { upperFirst } from 'es-toolkit';
import type { LucideIcon } from 'lucide-react';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { COMMA_MESSAGE } from '../../state';
import { RowButton } from './row-button';

const ROW_BUTTONS = { up: 'Move up', down: 'Move down', delete: 'Delete option' } as const;
type RowAction = keyof typeof ROW_BUTTONS;

// Google's hues in Google's order, each the palette's 500 step, in one row.
const OPTION_COLORS: EigenColor[][] = [
    (['red', 'orange', 'yellow', 'green', 'blue', 'teal', 'purple'] as const).map((name) => ({
        label: upperFirst(name),
        name: upperFirst(name),
        value: eigenColor(name, 500),
    })),
];
const EMPTY_ROW: ListOption = { text: '' };

type OptionsFieldProps = {
    options: readonly ListOption[];
    // Whether a cell may hold several of them.
    several: boolean;
    onChange: (options: readonly ListOption[]) => void;
    problem?: string;
    // Whether the options are still the ones the rule's cells hold.
    filledIn: boolean;
};

export function OptionsField({ options, several, onChange, problem, filledIn }: OptionsFieldProps) {
    const id = useId();
    const submitted = useFormSubmitted();
    const listRef = useRef<HTMLUListElement>(null);
    // The row that takes the focus once it is drawn, in its box or on one of its buttons.
    const [focus, setFocus] = useState<{ at: number; button?: RowAction }>();
    const rows = options.length > 0 ? options : [EMPTY_ROW];
    const last = rows.length - 1;
    const full = rows.length >= MAX_LIST_OPTIONS;
    const hasComma = ({ text }: ListOption) => several && text.includes(',');
    const blamed = rows.some(hasComma)
        ? undefined
        : Math.max(
              0,
              rows.findIndex(({ text }) => text.trim() !== ''),
          );

    useEffect(() => {
        if (!focus) return;
        const row = listRef.current?.children[focus.at];
        const name = focus.button && ROW_BUTTONS[focus.button];
        const button = row?.querySelector<HTMLElement>(`button[aria-label="${name}"]:not(:disabled)`);
        (button ?? row?.querySelector('input'))?.focus();
    }, [focus]);

    const change = (next: readonly ListOption[], at: number, button?: RowAction) => {
        onChange(next);
        setFocus({ at, button });
    };
    const move = (from: number, to: number, button: RowAction) =>
        change(rows.with(from, rows[to]).with(to, rows[from]), to, button);

    const paste = (event: React.ClipboardEvent<HTMLInputElement>, at: number) => {
        const { value, selectionStart, selectionEnd } = event.currentTarget;
        const pasted = textLines(event.clipboardData.getData('text/plain'));
        if (pasted.length < 2) return;
        event.preventDefault();
        const before = value.slice(0, selectionStart ?? value.length);
        const after = value.slice(selectionEnd ?? value.length);
        const lines = textLines(`${before}${pasted.join('\n')}${after}`).slice(0, MAX_LIST_OPTIONS - last);
        const pastedRows = lines.map((text, line) => ({ ...(line === 0 && rows[at]), text }));
        change(rows.toSpliced(at, 1, ...pastedRows), at + lines.length - 1);
    };

    return (
        <Field>
            <FieldTitle id={id}>Options</FieldTitle>
            <ul ref={listRef} aria-labelledby={id} className="flex flex-col gap-2">
                {rows.map((option, at) => {
                    const name = `Option ${at + 1}`;
                    const error = hasComma(option) ? COMMA_MESSAGE : submitted && at === blamed && problem;
                    const errorId = `${id}-${at}-error`;
                    const rowButton = (button: RowAction, icon: LucideIcon, disabled: boolean, onClick: () => void) => (
                        <RowButton
                            icon={icon}
                            tooltipText={ROW_BUTTONS[button]}
                            disabled={disabled}
                            onClick={onClick}
                        />
                    );
                    return (
                        // Two options may read the same while they are typed, so a row is its place in the list.
                        <li key={name} className="group">
                            <div className="flex items-center">
                                <OptionColor
                                    label={`${name} color`}
                                    color={option.color}
                                    onChange={(color) =>
                                        onChange(rows.with(at, { text: option.text, ...(color && { color }) }))
                                    }
                                />
                                <Input
                                    {...NO_AUTOFILL}
                                    aria-label={name}
                                    aria-invalid={!!error || undefined}
                                    aria-describedby={error ? errorId : undefined}
                                    spellCheck={false}
                                    maxLength={MAX_SHORT_TEXT}
                                    className="mr-1 min-w-0 flex-1"
                                    value={option.text}
                                    onChange={(event) =>
                                        onChange(rows.with(at, { ...option, text: event.target.value }))
                                    }
                                    onPaste={(event) => paste(event, at)}
                                    onKeyDown={(event) => {
                                        const { key, metaKey, ctrlKey, nativeEvent } = event;
                                        if (key !== 'Enter' || metaKey || ctrlKey || nativeEvent.isComposing) return;
                                        event.preventDefault();
                                        if (!full) change(rows.toSpliced(at + 1, 0, EMPTY_ROW), at + 1);
                                    }}
                                />
                                {/* Around the buttons, as a disabled one sets an opacity of its own. */}
                                <div className={cn('flex shrink-0', HOVER_REVEAL_CLASS)}>
                                    {rowButton('up', ArrowUp, at === 0, () => move(at, at - 1, 'up'))}
                                    {rowButton('down', ArrowDown, at === last, () => move(at, at + 1, 'down'))}
                                    {rowButton('delete', Trash2, false, () =>
                                        change(rows.toSpliced(at, 1), Math.max(0, Math.min(at, last - 1)), 'delete'),
                                    )}
                                </div>
                            </div>
                            {error && (
                                <FieldError id={errorId} className="mt-1">
                                    {error}
                                </FieldError>
                            )}
                        </li>
                    );
                })}
            </ul>
            {filledIn && <FieldDescription>Filled in from your cells</FieldDescription>}
            <div>
                <Button
                    variant="outline"
                    size="sm"
                    disabled={full}
                    onClick={() => change([...rows, EMPTY_ROW], rows.length)}
                >
                    Add another item
                </Button>
            </div>
        </Field>
    );
}

type OptionColorProps = { label: string; color?: string; onChange: (color: string) => void };

// A swatch of an option's color, a dot or the plain pill's gray, that opens the palette and closes after a pick.
function OptionColor({ label, color, onChange }: OptionColorProps) {
    const [open, setOpen] = useState(false);
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <Button variant="outline" size="icon" aria-label={label} className="mr-1 bg-transparent">
                    <span
                        className={cn('size-4 rounded-full', !color && 'bg-muted ring-1 ring-input ring-inset')}
                        style={{ backgroundColor: color }}
                    />
                </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-3" align="start">
                <ColorPicker
                    value={color ?? ''}
                    colors={OPTION_COLORS}
                    columns={OPTION_COLORS[0].length}
                    resetLabel="No color"
                    onChange={(picked) => {
                        onChange(picked);
                        setOpen(false);
                    }}
                />
            </PopoverContent>
        </Popover>
    );
}

// The lines of a text that hold one, each cut to the length of an option, as a typed one is.
function textLines(text: string): string[] {
    return text
        .split(/[\r\n]+/)
        .map((line) => truncateText(line.trim(), MAX_SHORT_TEXT))
        .filter((line) => line !== '');
}
