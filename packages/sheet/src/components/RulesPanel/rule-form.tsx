// The form a rule is made or changed in, in place of the panel's list: the column with its back and its X, the rule's
// range, the fields of its kind, which the host draws, and Cancel and Done. A new rule opens on its range, which then
// follows the grid. The ranges are outlined on the grid while the form shows. Back, Esc, the X and a menu that asks for
// the other kind of rule ask "Discard changes?" once something is typed; Cancel drops it without asking. Beside it is
// the checkbox an editor asks a yes or no with, such as Stop if true.

import { Checkbox } from '@workspace/ui/components/checkbox';
import { Field, FieldLabel } from '@workspace/ui/components/field';
import { FormFooter } from '@workspace/ui/components/form-dialog';
import { FormShell } from '@workspace/ui/components/form-shell';
import { DetailColumn } from '@workspace/ui/components/layout/app';
import { isTypingTarget } from '@workspace/ui/hooks/is-typing-target';
import { useDiscardChanges } from '@workspace/ui/hooks/use-discard-changes';
import type { ReactNode } from 'react';
import { useEffect, useEffectEvent, useId, useRef } from 'react';
import { useRuleOutline } from '../../hooks/useRuleOutline';
import type { RuleProblem, RulesKind } from '../../state';
import { RangeField } from './range-field';

// What the panel hands the editor of either kind for its form.
export type RuleFormHost = {
    title: string;
    kind: RulesKind;
    // The kind the panel's host shows now, another one once its menu asked for that.
    wanted: RulesKind;
    onKindChange: (kind: RulesKind | null) => void;
    // Back to the list.
    onBack: () => void;
    sheetId: string;
    isNew: boolean;
    hidden: boolean;
};

type RuleFormProps = RuleFormHost & {
    ranges: string;
    onRangesChange: (ranges: string) => void;
    // Why the draft can't be saved, its range's own here and the rest in the host's fields.
    problem?: RuleProblem;
    changed: boolean;
    // Returns false to stay open, such as for a problem a field shows.
    onSave: () => false | undefined;
    children: ReactNode;
};

export function RuleForm({
    title,
    kind,
    wanted,
    onKindChange,
    onBack,
    sheetId,
    isNew,
    hidden,
    ranges,
    onRangesChange,
    problem,
    changed,
    onSave,
    children,
}: RuleFormProps) {
    useRuleOutline(sheetId, hidden ? undefined : ranges);
    const bodyRef = useRef<HTMLDivElement>(null);
    // Where the answer Discard goes.
    const exit = useRef(onBack);
    const discard = useDiscardChanges({ open: true, changed, pending: false, onDiscard: () => exit.current() });
    const leave = (to: () => void) => {
        exit.current = to;
        discard.onOpenChange(false);
    };

    const askForWanted = useEffectEvent(() => {
        // The host goes on showing this kind until the person answers.
        if (changed) onKindChange(kind);
        leave(() => {
            onBack();
            onKindChange(wanted);
        });
    });
    useEffect(() => {
        if (wanted !== kind) askForWanted();
    }, [wanted, kind]);

    const onEscape = useEffectEvent((event: KeyboardEvent) => {
        // A popover, such as a color picker, has used the key already.
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        const inForm = event.target instanceof Node && !!bodyRef.current?.contains(event.target);
        // A field outside the form, such as the cell editor, keeps its own Esc.
        if (!inForm && isTypingTarget()) return;
        event.preventDefault();
        leave(onBack);
    });
    useEffect(() => {
        if (hidden) return;
        // On the document, so it comes before the column's own Esc, which closes the panel.
        const onKeyDown = (event: KeyboardEvent) => onEscape(event);
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [hidden]);

    return (
        <>
            <DetailColumn
                width="panel"
                rightSlot
                title={title}
                onBack={() => leave(onBack)}
                // A hidden panel leaves Esc to the one over it.
                onClose={hidden ? undefined : () => leave(() => onKindChange(null))}
                fill
            >
                <div ref={bodyRef} className="h-full" onFocus={discard.onFocus}>
                    <FormShell
                        className="flex h-full flex-col"
                        autoFocus={isNew}
                        onSubmit={() => {
                            if (onSave() === false) return false;
                            onBack();
                        }}
                    >
                        <div className="app-detail-body flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
                            <RangeField
                                label="Apply to range"
                                value={ranges}
                                onChange={onRangesChange}
                                problem={problem?.field === 'ranges' ? problem.message : undefined}
                                sheetId={sheetId}
                                several
                                hidden={hidden}
                            />
                            {children}
                        </div>
                        <div className="shrink-0 border-t app-gutter-x py-2">
                            <FormFooter pending={false} onCancel={onBack} submitLabel="Done" />
                        </div>
                    </FormShell>
                </div>
            </DetailColumn>
            {discard.dialog}
        </>
    );
}

type CheckboxFieldProps = { label: string; checked: boolean; onChange: (checked: boolean) => void };

export function CheckboxField({ label, checked, onChange }: CheckboxFieldProps) {
    const id = useId();
    return (
        <Field orientation="horizontal">
            <Checkbox id={id} checked={checked} onCheckedChange={(next) => onChange(next === true)} />
            <FieldLabel htmlFor={id} className="font-normal">
                {label}
            </FieldLabel>
        </Field>
    );
}
