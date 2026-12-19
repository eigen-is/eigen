// The dialog that creates or edits a label: its name and color, and deleting it after a confirmation. A name of only
// spaces is refused under the field, and the name is saved trimmed. Contacts opens it from its label list.

import { EIGEN_ACCENT_COLORS_SHUFFLED, LABEL_NAME_MAX_LENGTH } from '@workspace/lib/constants';
import type { Label } from '@workspace/lib/types/label';
import { FIELD_MESSAGES } from '@workspace/lib/validation';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar/tooltip-button';
import { ColorPickerSwatch, IDENTITY_COLORS } from '@workspace/ui/components/media';
import { TextField } from '@workspace/ui/components/text-field';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';

type LabelDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    selectedLabel: Label | null;
    // Rejects when the save fails, which keeps the dialog open.
    onSubmit: (data: Omit<Label, 'id'>) => Promise<unknown>;
    onDelete: () => void | Promise<void>;
    labelCount?: number;
};

export function LabelDialog({
    open,
    onOpenChange,
    selectedLabel,
    onSubmit,
    onDelete,
    labelCount = 0,
}: LabelDialogProps) {
    const [showDeleteConfirmation, setShowDeleteConfirmation] = useState(false);

    return (
        <>
            <FormDialog open={open} onOpenChange={onOpenChange} title={selectedLabel ? 'Edit label' : 'New label'}>
                <LabelForm
                    selectedLabel={selectedLabel}
                    labelCount={labelCount}
                    onSubmit={onSubmit}
                    onDelete={() => setShowDeleteConfirmation(true)}
                />
            </FormDialog>

            {/* Stacked on the open form, so a canceled delete leaves its edits in place. */}
            <ConfirmDialog
                open={showDeleteConfirmation}
                onOpenChange={setShowDeleteConfirmation}
                title="Delete label"
                description={
                    <>
                        Delete <strong>{selectedLabel?.name}</strong>? This cannot be undone.
                    </>
                }
                onConfirm={onDelete}
                confirmText="Delete"
                destructive
            />
        </>
    );
}

function LabelForm({
    selectedLabel,
    labelCount,
    onSubmit,
    onDelete,
}: {
    selectedLabel: Label | null;
    labelCount: number;
    onSubmit: (data: Omit<Label, 'id'>) => Promise<unknown>;
    onDelete: () => void;
}) {
    // As the dialog opened, so a peer's edit of the label meanwhile isn't a change of this form.
    const [initial] = useState(() => ({
        name: selectedLabel?.name ?? '',
        color:
            selectedLabel?.color ??
            EIGEN_ACCENT_COLORS_SHUFFLED[labelCount % EIGEN_ACCENT_COLORS_SHUFFLED.length].value,
    }));
    const [name, setName] = useState(initial.name);
    const [color, setColor] = useState(initial.color);
    const problem = !name.trim() && FIELD_MESSAGES.nameMissing;

    return (
        <FormDialogForm
            changed={name !== initial.name || color !== initial.color}
            submitLabel={selectedLabel ? 'Save' : 'Create'}
            onSubmit={async () => {
                if (problem) return false;
                await onSubmit({ name: name.trim(), color });
            }}
            footerStart={selectedLabel && <TooltipButton icon={Trash2} tooltipText="Delete label" onClick={onDelete} />}
        >
            <TextField
                label="Label name"
                maxLength={LABEL_NAME_MAX_LENGTH}
                value={name}
                onChange={setName}
                problem={problem}
                addon={
                    <ColorPickerSwatch
                        value={color}
                        onChange={setColor}
                        colors={IDENTITY_COLORS}
                        className="size-6 rounded-sm"
                    />
                }
            />
        </FormDialogForm>
    );
}
