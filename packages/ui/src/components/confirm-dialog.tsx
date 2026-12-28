// A yes/no dialog for one action, such as deleting a team, that may await a mutation: the buttons wait while it runs,
// and it closes once the action succeeds. With nothing to edit, a server refusal closes it too, since another try gets
// the same no; a failure another try could get past keeps it open beside the error toast. It closes at once, with no
// fade, so the focus is back in what it asked over before the user types on.

import { isRefusal } from '@workspace/lib/api-error';
import type { ReactNode } from 'react';
import { useDialogPending } from '../hooks/use-dialog-pending';
import { Button } from './button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './dialog';

export type ConfirmDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title: string;
    description: ReactNode;
    // The dialog waits for a promise and ignores what it resolves with.
    onConfirm: () => unknown;
    cancelText?: string;
    confirmText?: string;
    destructive?: boolean;
    // A text of three lines or more reads cramped in the narrow box, so it takes the wide one.
    size?: 'sm' | 'lg';
    // Where the focus goes as the dialog closes, for a host with no trigger to hand it back to.
    onCloseAutoFocus?: (event: Event) => void;
};

export function ConfirmDialog({
    open,
    onOpenChange,
    title,
    description,
    onConfirm,
    cancelText = 'Cancel',
    confirmText = 'Confirm',
    destructive = false,
    size = 'sm',
    onCloseAutoFocus,
}: ConfirmDialogProps) {
    const { pending, run, handleOpenChange } = useDialogPending({ open, onOpenChange });

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogContent size={size} closesAtOnce onCloseAutoFocus={onCloseAutoFocus}>
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>{description}</DialogDescription>
                </DialogHeader>
                <DialogFooter>
                    <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
                        {cancelText}
                    </Button>
                    <Button
                        variant={destructive ? 'destructive' : 'default'}
                        // Returns nothing to `run`, which would keep the dialog open on a mutation's false.
                        onClick={() =>
                            run(async () => {
                                try {
                                    await onConfirm();
                                } catch (error) {
                                    if (!isRefusal(error)) throw error;
                                }
                            })
                        }
                        pending={pending}
                    >
                        {confirmText}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
