// The Manage rules dialog, opened from the Format menu: the current sheet's conditional-format rules in their order,
// as its book lists them, each with its range, a plain-English description and a swatch of its style. Its delete
// button per rule asks first, then deletes the rule, so the dialog is a list with only Close in its footer.

import type { ConditionalFormatRecord } from '@workspace/lib/sheets/ops';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { DialogFooter } from '@workspace/ui/components/dialog';
import { FormDialog } from '@workspace/ui/components/form-dialog';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import { Trash2 } from 'lucide-react';
import { useContext } from 'react';
import { WorkbookContext } from '../../context';
import { useDialogProps } from '../../hooks/useDialog';
import { rangesText } from '../../state';
import { deleteRules } from '../../state/writers/rules';
import { describeRule, RuleSwatch } from '../RulesPanel/rule-summary';

export function ManageRules() {
    const { context, setContext } = useContext(WorkbookContext);
    const dialogProps = useDialogProps();
    const rules = context.book.sheet(context.currentSheetId)?.rules('conditionalFormat') ?? [];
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
                                <div className="font-medium truncate">{describeRule(rule, context)}</div>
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
                            Delete <strong>{describeRule(deleting[1], context)}</strong> on{' '}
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
