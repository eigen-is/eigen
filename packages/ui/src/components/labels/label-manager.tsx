// The Labels section of Contacts' sidebar: each label links to its filtered list and takes contacts dropped on it, and
// the + and pencil buttons open LabelDialog to add, edit or delete one.

import { useAddLabel, useDeleteLabel, useUpdateLabel } from '@workspace/lib/contacts';
import type { Label } from '@workspace/lib/types/label';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { DroppableSidebarItem, EditableSidebarItem, SidebarSection } from '../layout/sidebar';
import { TooltipButton } from '../layout/toolbar/tooltip-button';
import { LabelDialog } from './label-dialog';

type LabelManagerProps = {
    labels: readonly Label[];
    condensed?: boolean;
    onItemDrop: (itemIds: string[], labelId: string) => void;
};

export function LabelManager({ labels, condensed = false, onItemDrop }: LabelManagerProps) {
    const [selectedLabel, setSelectedLabel] = useState<Label | null>(null);
    const [dialogOpen, setDialogOpen] = useState(false);
    const { mutateAsync: addLabel } = useAddLabel();
    const { mutateAsync: updateLabel } = useUpdateLabel();
    const { mutateAsync: deleteLabel } = useDeleteLabel();

    const handleAddLabel = () => {
        setSelectedLabel(null);
        setDialogOpen(true);
    };

    const handleEditClick = (label: Label) => {
        setSelectedLabel(label);
        setDialogOpen(true);
    };

    const handleSubmit = (data: Omit<Label, 'id'>) =>
        selectedLabel ? updateLabel({ ...selectedLabel, ...data }) : addLabel(data);

    const handleDeleteLabel = async () => {
        if (!selectedLabel) return;
        // Awaited, so a failed delete leaves the label dialog open.
        await deleteLabel(selectedLabel.id);
        setDialogOpen(false);
    };

    return (
        <>
            <SidebarSection
                condensed={condensed}
                title="Labels"
                action={<TooltipButton icon={Plus} tooltipText="Add new label" onClick={handleAddLabel} />}
            >
                {labels.map((label) => (
                    <EditableSidebarItem
                        key={label.id}
                        editLabel={`Edit label ${label.name}`}
                        onEdit={() => handleEditClick(label)}
                        condensed={condensed}
                    >
                        <DroppableSidebarItem
                            acceptTypes={['contact']}
                            onDrop={(data) => onItemDrop(data.ids, label.id)}
                            icon={null}
                            label={label.name}
                            colorDot={label.color}
                            to={`/label/${label.id.toLowerCase()}`}
                            condensed={condensed}
                        />
                    </EditableSidebarItem>
                ))}
            </SidebarSection>

            <LabelDialog
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                selectedLabel={selectedLabel}
                onSubmit={handleSubmit}
                onDelete={handleDeleteLabel}
                labelCount={labels.length}
            />
        </>
    );
}
