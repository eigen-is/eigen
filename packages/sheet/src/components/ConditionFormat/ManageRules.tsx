// The Manage rules dialog, opened from the Format menu: the current sheet's conditional-format rules in their order,
// as its book lists them, each with its range, a plain-English description and a swatch of its style. Its delete
// button per rule asks first, then deletes the rule, so the dialog is a list with only Close in its footer.

import { parseStored, printA1, rangeToA1 } from '@workspace/formula/text';
import type { ConditionalFormatRecord, DefaultRuleRecord, Rect } from '@workspace/lib/sheets/ops';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { DialogFooter } from '@workspace/ui/components/dialog';
import { FormDialog } from '@workspace/ui/components/form-dialog';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import { Trash2 } from 'lucide-react';
import { useContext } from 'react';
import { WorkbookContext } from '../../context';
import { useDialogProps } from '../../hooks/useDialog';
import { deleteRules } from '../../state/writers/rules';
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
    const rules = context.book.sheet(context.currentSheetId)?.rules('conditionalFormat') ?? [];
    const sheetName = (id: string) => context.book.sheet(id)?.fields.name;
    const deleteDialog = useDialogValue<[string, Readonly<ConditionalFormatRecord>]>();
    const deleting = deleteDialog.value;

    return (
        <FormDialog
            {...dialogProps}
            title="Manage rules"
            // On the first delete button a stray Enter would ask to delete that rule, so the dialog takes the focus.
            onOpenAutoFocus={(event) => {
                event.preventDefault();
                if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
            }}
        >
            {rules.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">No rules on this sheet.</p>
            ) : (
                <div className="max-h-[40vh] overflow-y-auto border border-border rounded-md divide-y divide-border">
                    {rules.map(([id, rule]) => (
                        <div key={id} className="flex items-center gap-3 px-3 py-2 text-sm">
                            <RuleSwatch rule={rule} />
                            <div className="flex-1 min-w-0">
                                <div className="font-medium truncate">{describeRule(rule, sheetName)}</div>
                                <div className="text-xs text-muted-foreground truncate">{rangesText(rule.ranges)}</div>
                            </div>
                            <TooltipButton
                                icon={Trash2}
                                tooltipText="Delete rule"
                                className="h-7 w-7 shrink-0"
                                onClick={() => deleteDialog.openDialog([id, rule])}
                            />
                        </div>
                    ))}
                </div>
            )}

            <DialogFooter showCloseButton />
            {deleting && (
                <ConfirmDialog
                    open={deleteDialog.open}
                    onOpenChange={deleteDialog.setOpen}
                    title="Delete rule?"
                    description={
                        <>
                            Delete <strong>{describeRule(deleting[1], sheetName)}</strong> on{' '}
                            {rangesText(deleting[1].ranges)}? Its cells lose this formatting.
                        </>
                    }
                    confirmText="Delete"
                    destructive
                    onConfirm={() =>
                        setContext((ctx, apply) =>
                            deleteRules(ctx, apply, ctx.currentSheetId, 'conditionalFormat', [deleting[0]]),
                        )
                    }
                />
            )}
        </FormDialog>
    );
}

function rangesText(ranges: readonly Rect[]): string {
    return ranges
        .map(([top, left, bottom, right]) => rangeToA1({ row: [top, bottom], column: [left, right] }))
        .join(', ');
}

function RuleSwatch({ rule }: { rule: Readonly<ConditionalFormatRecord> }) {
    if (rule.type === 'default') {
        return (
            <div
                className="w-8 h-6 rounded border border-border text-2xs font-medium flex items-center justify-center shrink-0"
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
    const [color] = rule.format;
    return (
        <div className="w-8 h-6 rounded border border-border shrink-0 flex items-center px-0.5">
            <div className="h-3 w-5 rounded-sm" style={{ backgroundColor: color }} />
        </div>
    );
}

function describeRule(rule: Readonly<ConditionalFormatRecord>, sheetName: (id: string) => string | undefined): string {
    switch (rule.type) {
        case 'colorGradation':
            return 'Color scale';
        case 'dataBar':
            return 'Data bar';
        case 'default':
            return describeDefaultRule(rule, sheetName);
    }
}

function describeDefaultRule(rule: Readonly<DefaultRuleRecord>, sheetName: (id: string) => string | undefined): string {
    const label = RULE_LABELS[rule.conditionName] ?? rule.conditionName;
    const values = rule.conditionValue;
    switch (rule.conditionName) {
        // A formula rule holds its stored key, which reads as typed at the rule's first cell.
        case 'formula': {
            const key = String(values[0]);
            const tree = parseStored(key);
            return `${label} ${'reason' in tree ? key.slice(1) : printA1(tree, rule.ranges[0][0], rule.ranges[0][1], sheetName)}`;
        }
        case 'greaterThan':
        case 'greaterThanOrEqual':
        case 'lessThan':
        case 'lessThanOrEqual':
        case 'equal':
        case 'notEqual':
        case 'textContains':
        case 'occurrenceDate':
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
