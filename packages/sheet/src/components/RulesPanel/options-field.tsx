// The options of a drop-down, one row each, in the validation editor. Enter adds a row under the one typed in, pasted
// lines become a row each, and a row's buttons move or delete it. The focus stays in the rows whatever changes. An
// option with a comma is refused under its own row at once, as the list is stored joined by commas, and the other
// problems of the list show under its first option once Done was pressed.

import { Button } from '@workspace/ui/components/button';
import { Field, FieldDescription, FieldError, FieldTitle } from '@workspace/ui/components/field';
import { useFormSubmitted } from '@workspace/ui/components/form-shell';
import { Input } from '@workspace/ui/components/input';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { NO_AUTOFILL } from '@workspace/ui/components/text-field';
import { cn, HOVER_REVEAL_CLASS } from '@workspace/ui/lib/utils';
import type { LucideIcon } from 'lucide-react';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { COMMA_MESSAGE } from '../../state';

const ROW_BUTTONS = { up: 'Move up', down: 'Move down', delete: 'Delete option' } as const;
type RowButton = keyof typeof ROW_BUTTONS;

type OptionsFieldProps = {
    options: readonly string[];
    onChange: (options: readonly string[]) => void;
    problem?: string;
    // Whether the options are still the ones the rule's cells hold.
    filledIn: boolean;
};

export function OptionsField({ options, onChange, problem, filledIn }: OptionsFieldProps) {
    const id = useId();
    const submitted = useFormSubmitted();
    const listRef = useRef<HTMLUListElement>(null);
    // The row that takes the focus once it is drawn, in its box or on one of its buttons.
    const [focus, setFocus] = useState<{ at: number; button?: RowButton }>();
    const rows = options.length > 0 ? options : [''];
    const last = rows.length - 1;
    const blamed = rows.some(hasComma)
        ? undefined
        : Math.max(
              0,
              rows.findIndex((option) => option.trim() !== ''),
          );

    useEffect(() => {
        if (!focus) return;
        const row = listRef.current?.children[focus.at];
        const name = focus.button && ROW_BUTTONS[focus.button];
        const button = row?.querySelector<HTMLElement>(`button[aria-label="${name}"]:not(:disabled)`);
        (button ?? row?.querySelector('input'))?.focus();
    }, [focus]);

    const change = (next: readonly string[], at: number, button?: RowButton) => {
        onChange(next);
        setFocus({ at, button });
    };
    const move = (from: number, to: number, button: RowButton) =>
        change(rows.with(from, rows[to]).with(to, rows[from]), to, button);

    const paste = (event: React.ClipboardEvent<HTMLInputElement>, at: number) => {
        const { value, selectionStart, selectionEnd } = event.currentTarget;
        const pasted = textLines(event.clipboardData.getData('text/plain'));
        if (pasted.length < 2) return;
        event.preventDefault();
        const before = value.slice(0, selectionStart ?? value.length);
        const after = value.slice(selectionEnd ?? value.length);
        const lines = textLines(`${before}${pasted.join('\n')}${after}`);
        change(rows.toSpliced(at, 1, ...lines), at + lines.length - 1);
    };

    return (
        <Field>
            <FieldTitle id={id}>Options</FieldTitle>
            <ul ref={listRef} aria-labelledby={id} className="flex flex-col gap-2">
                {rows.map((option, at) => {
                    const name = `Option ${at + 1}`;
                    const error = hasComma(option) ? COMMA_MESSAGE : submitted && at === blamed && problem;
                    const errorId = `${id}-${at}-error`;
                    const rowButton = (button: RowButton, icon: LucideIcon, disabled: boolean, onClick: () => void) => (
                        <TooltipButton
                            icon={icon}
                            tooltipText={ROW_BUTTONS[button]}
                            disabled={disabled}
                            onClick={onClick}
                            className="h-7 w-7"
                        />
                    );
                    return (
                        // Two options may read the same while they are typed, so a row is its place in the list.
                        <li key={name} className="group">
                            <div className="flex items-center">
                                <Input
                                    {...NO_AUTOFILL}
                                    aria-label={name}
                                    aria-invalid={!!error || undefined}
                                    aria-describedby={error ? errorId : undefined}
                                    spellCheck={false}
                                    className="mr-1 min-w-0 flex-1"
                                    value={option}
                                    onChange={(event) => onChange(rows.with(at, event.target.value))}
                                    onPaste={(event) => paste(event, at)}
                                    onKeyDown={(event) => {
                                        const { key, metaKey, ctrlKey, nativeEvent } = event;
                                        if (key !== 'Enter' || metaKey || ctrlKey || nativeEvent.isComposing) return;
                                        event.preventDefault();
                                        change(rows.toSpliced(at + 1, 0, ''), at + 1);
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
                <Button variant="outline" size="sm" onClick={() => change([...rows, ''], rows.length)}>
                    Add another item
                </Button>
            </div>
        </Field>
    );
}

const hasComma = (option: string) => option.includes(',');

// The lines of a text that hold one.
function textLines(text: string): string[] {
    return text
        .split(/[\r\n]+/)
        .map((line) => line.trim())
        .filter((line) => line !== '');
}
