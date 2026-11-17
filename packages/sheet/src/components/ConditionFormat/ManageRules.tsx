// The Manage rules dialog, opened from the Format menu: the current sheet's conditional-format rules in their order,
// as its book lists them, each with its range, a plain-English description and a swatch of its style. Its delete
// button per rule removes that rule by its id at once, so the dialog is a list with only Close in its footer.

import { compareRules } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord } from '@workspace/lib/sheets/ops';
import { Button } from '@workspace/ui/components/button';
import { DialogFooter } from '@workspace/ui/components/dialog';
import { FormDialog } from '@workspace/ui/components/form-dialog';
import { X } from 'lucide-react';
import { useContext } from 'react';
import { WorkbookContext } from '../../context';
import { rangeToA1 } from '../../engine/a1-notation';
import { useDialogProps } from '../../hooks/useDialog';
import { deleteSheetRule } from '../../state';
import { RULE_COPY } from './ConditionRules';

// A rule the dialog made lists under the label it was made with. The others come from a file or from a value that reads
// a cell, such as a formula rule.
const RULE_LABELS: Record<string, string> = {
    ...Object.fromEntries(Object.entries(RULE_COPY).map(([name, copy]) => [name, copy.label])),
    greaterThanOrEqual: 'Greater than or equal to',
    lessThanOrEqual: 'Less than or equal to',
    notEqual: 'Not equal to',
    notBetween: 'Not between',
    formula: 'Custom formula',
};

export function ManageRules() {
    const { context, setContext } = useContext(WorkbookContext);
    const dialogProps = useDialogProps();
    const rules = [...(context.book.sheet(context.currentSheetId)?.records('conditionalFormat') ?? [])].sort(
        ([idA, a], [idB, b]) => compareRules(a.order, idA, b.order, idB),
    );

    return (
        <FormDialog {...dialogProps} title="Manage rules" size="md">
            {rules.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">No rules on this sheet.</p>
            ) : (
                <div className="max-h-[40vh] overflow-y-auto border border-border rounded-md divide-y divide-border">
                    {rules.map(([id, rule]) => (
                        <div key={id} className="flex items-center gap-3 px-3 py-2 text-sm">
                            <RuleSwatch rule={rule} />
                            <div className="flex-1 min-w-0">
                                <div className="font-medium truncate">{describeRule(rule)}</div>
                                <div className="text-xs text-muted-foreground truncate">
                                    {rule.ranges
                                        .map(([top, left, bottom, right]) =>
                                            rangeToA1({ row: [top, bottom], column: [left, right] }),
                                        )
                                        .join(', ')}
                                </div>
                            </div>
                            <Button
                                variant="ghost"
                                size="icon"
                                aria-label="Delete rule"
                                className="h-7 w-7 shrink-0"
                                onClick={() => setContext((ctx) => deleteSheetRule(ctx, id))}
                            >
                                <X className="h-3.5 w-3.5" />
                            </Button>
                        </div>
                    ))}
                </div>
            )}

            <DialogFooter showCloseButton />
        </FormDialog>
    );
}

function describeDefaultRule(rule: Readonly<Extract<ConditionalFormatRecord, { type: 'default' }>>): string {
    const label = RULE_LABELS[rule.conditionName] ?? rule.conditionName;
    const values = rule.conditionValue ?? [];

    switch (rule.conditionName) {
        case 'greaterThan':
        case 'greaterThanOrEqual':
        case 'lessThan':
        case 'lessThanOrEqual':
        case 'equal':
        case 'notEqual':
        case 'textContains':
        case 'occurrenceDate':
        case 'formula':
            return values[0] != null ? `${label} ${values[0]}` : label;
        case 'between':
        case 'notBetween':
            return values.length >= 2 ? `${label} ${values[0]} and ${values[1]}` : label;
        case 'top10':
            return values[0] != null ? `Top ${values[0]}` : label;
        case 'top10_percent':
            return values[0] != null ? `Top ${values[0]}%` : label;
        case 'last10':
            return values[0] != null ? `Last ${values[0]}` : label;
        case 'last10_percent':
            return values[0] != null ? `Last ${values[0]}%` : label;
        case 'duplicateValue':
            return values[0] === '1' ? 'Unique value' : label;
        default:
            return label;
    }
}

function describeRule(rule: Readonly<ConditionalFormatRecord>): string {
    switch (rule.type) {
        case 'colorGradation':
            return 'Color scale';
        case 'dataBar':
            return 'Data bar';
        case 'default':
            return describeDefaultRule(rule);
    }
}

function RuleSwatch({ rule }: { rule: Readonly<ConditionalFormatRecord> }) {
    if (rule.type === 'default') {
        return (
            <div
                className="w-8 h-6 rounded border border-border text-[10px] font-medium flex items-center justify-center shrink-0"
                style={{
                    backgroundColor: rule.format.cellColor ?? undefined,
                    color: rule.format.textColor ?? undefined,
                }}
            >
                Ab
            </div>
        );
    }
    if (rule.type === 'colorGradation') {
        return (
            <div
                className="w-8 h-6 rounded border border-border shrink-0"
                style={{ background: `linear-gradient(to right, ${rule.format.join(', ')})` }}
            />
        );
    }
    if (rule.type === 'dataBar') {
        const [color] = rule.format;
        return (
            <div className="w-8 h-6 rounded border border-border shrink-0 flex items-center px-0.5">
                <div className="h-3 w-5 rounded-sm" style={{ backgroundColor: color }} />
            </div>
        );
    }
    return <div className="w-8 h-6 rounded border border-border shrink-0" />;
}
