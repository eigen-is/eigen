// The Labels section of a sidebar, such as Contacts': each label links to its filtered list and may take dropped
// items, and the + and pencil buttons open LabelDialog to add, edit or delete one.

import { useAddLabel, useDeleteLabel, useUpdateLabel } from '@workspace/lib/contacts';
import type { Label } from '@workspace/lib/types/label';
import { cn, SOFT_HOVER_REVEAL_CLASS } from '@workspace/ui/lib/utils';
import { Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { SidebarItem } from '../layout/sidebar';
import { DroppableSidebarItem } from '../layout/sidebar/droppable-sidebar-item';
import { SidebarSection } from '../layout/sidebar/sidebar-section';
import { TooltipButton } from '../layout/toolbar/tooltip-button';
import { LabelDialog } from './label-dialog';
import type { LabelManagerProps } from './types';

export function LabelManager({
    labels,
    getLabelPath = (label) => `/label/${label.id.toLowerCase()}`,
    className,
    condensed = false,
    dropAcceptTypes,
    onItemDrop,
}: LabelManagerProps) {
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
                className={className}
                title="Labels"
                action={<TooltipButton icon={Plus} tooltipText="Add new label" onClick={handleAddLabel} />}
            >
                {labels.map((label) => {
                    const itemProps = {
                        icon: <></>,
                        label: label.name,
                        colorDot: label.color,
                        to: getLabelPath(label),
                        condensed,
                        className: condensed ? '' : 'pr-8 group-hover:bg-muted group-hover:text-foreground',
                    };
                    return (
                        <div key={label.id} className="group relative">
                            {dropAcceptTypes && onItemDrop ? (
                                <DroppableSidebarItem
                                    acceptTypes={dropAcceptTypes}
                                    onDrop={(data) => onItemDrop(data.ids, label.id)}
                                    {...itemProps}
                                />
                            ) : (
                                <SidebarItem {...itemProps} />
                            )}
                            {/* Beside the link, or a click on it would open the label too. */}
                            {!condensed && (
                                <div
                                    className={cn(
                                        SOFT_HOVER_REVEAL_CLASS,
                                        'absolute inset-y-0 right-2 flex items-center',
                                    )}
                                >
                                    <TooltipButton
                                        icon={Pencil}
                                        tooltipText="Edit label"
                                        onClick={() => handleEditClick(label)}
                                    />
                                </div>
                            )}
                        </div>
                    );
                })}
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
