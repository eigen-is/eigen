// The form of a page, such as Admin's Server settings or a contact's edit, on FormShell's keys and focused on its first
// field as it mounts. A draft page passes `onReset`, and its Save with nothing changed does nothing; any other names its
// submit, such as Create, and leaves to the caller what a Save with nothing changed means. While the form holds a
// change, a save that runs included, a LeaveGuard asks before the page is left, so the save's own navigation and
// Cancel's pass ignoreBlocker. A page left with a change starts anew when the browser's Back brings it back.

import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import type { DialogAction } from '../../../hooks/use-dialog-pending';
import { useDialogPending } from '../../../hooks/use-dialog-pending';
import { Button } from '../../button';
import { FormShell } from '../../form-shell';
import { LeaveGuard } from './leave-guard';
import { PageFooter } from './page-footer';

type PageFormProps = {
    // Returns or resolves false when its check refused, such as a field marked invalid, which then gets the focus.
    onSubmit: DialogAction;
    changed: boolean;
    // False for a form that ends a page of other settings, where a focus would scroll past them.
    autoFocus?: boolean;
    children: ReactNode;
} & (
    | {
          // Puts the draft back to what was saved.
          onReset: () => void;
          onCancel?: never;
          submitLabel?: never;
      }
    | {
          // Drops the draft without asking, as Cancel does everywhere: a navigation here passes ignoreBlocker.
          onCancel?: () => void;
          submitLabel: string;
          onReset?: never;
      }
);

export function PageForm({
    onSubmit,
    changed,
    autoFocus = true,
    onReset,
    onCancel,
    submitLabel = 'Save',
    children,
}: PageFormProps) {
    const { pending, run } = useDialogPending();
    const back = onReset ?? onCancel;

    // Back from another app can bring the page back as it was left, with the change the user chose to drop still in its
    // fields, as if it were saved. The guard goes first, or it would ask about the reload too.
    const [broughtBack, setBroughtBack] = useState(false);
    useEffect(() => {
        const onPageShow = (event: PageTransitionEvent) => setBroughtBack(event.persisted && changed);
        window.addEventListener('pageshow', onPageShow);
        return () => window.removeEventListener('pageshow', onPageShow);
    }, [changed]);
    useEffect(() => {
        if (broughtBack) window.location.reload();
    }, [broughtBack]);

    return (
        <FormShell
            className="space-y-6"
            onSubmit={() => (changed || !onReset ? run(onSubmit) : undefined)}
            autoFocus={autoFocus}
        >
            {children}
            <PageFooter>
                {back && (
                    <Button variant="outline" onClick={back} disabled={pending}>
                        {onReset ? 'Reset' : 'Cancel'}
                    </Button>
                )}
                <Button type="submit" pending={pending}>
                    {submitLabel}
                </Button>
            </PageFooter>
            <LeaveGuard active={changed && !broughtBack} />
        </FormShell>
    );
}
