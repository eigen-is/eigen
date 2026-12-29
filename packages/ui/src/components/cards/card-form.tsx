// The form that adds or edits a card, a comment's or a board's: title, description, attachments, color and
// assignee. It only stages them; the host saves them on submit and uploads the attachments, and Cancel touches
// nothing. It is on FormShell's keys, so Cmd+Enter saves from any field, and Save with no title says so under the
// field. It tells its host whether anything changed, so the host's Esc can ask before it drops the edit. Editing can
// offer Delete, which the host confirms.

import { useMyReference } from '@workspace/lib/auth';
import { withDrivePicks } from '@workspace/lib/chat';
import {
    DEFAULT_CARD_COLOR,
    EIGEN_STICKIES_COLORS,
    readableTextColor,
    softMark,
} from '@workspace/lib/constants/colors';
import type { AttachmentDraft, ChatAttachment } from '@workspace/lib/types/chat';
import type { CardFormPatch } from '@workspace/lib/types/comments';
import type { EffectiveMember } from '@workspace/lib/types/drive-access';
import type { Reference } from '@workspace/lib/types/owner';
import { FIELD_MESSAGES } from '@workspace/lib/validation';
import { DialogDescription, DialogHeader, DialogTitle } from '@workspace/ui/components/dialog';
import { LightEditor } from '@workspace/ui/components/editor/light-editor';
import { FormFooter } from '@workspace/ui/components/form-dialog';
import { FormShell } from '@workspace/ui/components/form-shell';
import { Label } from '@workspace/ui/components/label';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar/tooltip-button';
import { TextField } from '@workspace/ui/components/text-field';
import { Paperclip, Trash2 } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type { DialogAction } from '../../hooks/use-dialog-pending';
import { useFileDropTarget } from '../../hooks/use-file-drop-target';
import { useFilePasteTarget } from '../../hooks/use-file-paste-target';
import { AttachmentDraftChips } from '../attachment/attachment-draft-chips';
import { AssigneeChip } from '../comments/assignee-chip';
import { AssigneePicker } from '../comments/assignee-picker';
import { DrivePickerWithUpload } from '../drive/drive-picker-with-upload';
import { ColorSwatch } from '../media/color-swatch';

type CardFormProps = {
    // Edit hands on only the changed fields, so an unchanged save writes nothing. Create always hands on a trimmed
    // title and a color, so a new card is never untitled or uncolored.
    mode?: 'create' | 'edit';
    initialTitle?: string;
    initialDescription?: string;
    initialColor?: string;
    allowAttachments?: boolean;
    initialAttachments?: ChatAttachment[];
    // The assignee row shows only with members, and to someone signed in.
    members?: readonly EffectiveMember[];
    initialAssignee?: Reference | null;
    // The host runs it through its pending lifecycle, which says `pending` while it runs.
    onSave: (
        patch: CardFormPatch,
        attachments?: AttachmentDraft[],
        // Undefined when untouched, so the host skips the assignment.
        assignee?: Reference | null,
    ) => ReturnType<DialogAction>;
    pending: boolean;
    onCancel: () => void;
    onChangedChange: (changed: boolean) => void;
    // Editing only. The host confirms and deletes, and what was typed stays until it does.
    onDelete?: () => void;
    // A title above the form. A host that has its own, such as the card dialog, omits it.
    dialogTitle?: string;
    placeholderTitle?: string;
    placeholderDescription?: string;
    submitLabel?: string;
};

export function CardForm({
    mode = 'create',
    initialTitle = '',
    initialDescription = '',
    initialColor = DEFAULT_CARD_COLOR,
    allowAttachments = false,
    initialAttachments = [],
    members,
    initialAssignee = null,
    onSave,
    pending,
    onCancel,
    onChangedChange,
    onDelete,
    dialogTitle,
    placeholderTitle = 'Enter title',
    placeholderDescription = 'Enter description',
    submitLabel = 'Save',
}: CardFormProps) {
    const me = useMyReference();
    // What the form opened with. A value the host learns later, such as the card's assignee, leaves an open edit alone,
    // or a fresh edit would read as changed and its Save would undo what the host learned.
    const [initial] = useState(() => ({
        title: initialTitle,
        description: initialDescription,
        color: initialColor,
        assignee: initialAssignee,
        attachments: initialAttachments,
    }));
    const [title, setTitle] = useState(initial.title);
    const [description, setDescription] = useState(initial.description);
    const [color, setColor] = useState(initial.color);
    const [assignee, setAssignee] = useState(initial.assignee);
    const [drafts, setDrafts] = useState<AttachmentDraft[]>(initial.attachments);
    const [pickerOpen, setPickerOpen] = useState(false);
    // The editor rewrites a plain-text description as HTML as it loads. A save with no edits compares against that
    // form, or it would write the rewrite back.
    const [loadedDescription, setLoadedDescription] = useState(initial.description);
    const descriptionLabelId = useId();

    // Edit mode seeds the drafts with the card's own attachments, so comparing by identity finds any change.
    const draftsChanged =
        drafts.length !== initial.attachments.length || drafts.some((d, i) => d !== initial.attachments[i]);
    const changed =
        title !== initial.title ||
        description !== loadedDescription ||
        color !== initial.color ||
        assignee !== initial.assignee ||
        draftsChanged;
    useEffect(() => {
        onChangedChange(changed);
        return () => onChangedChange(false);
    }, [changed, onChangedChange]);

    const stageFiles = (files: File[]) => setDrafts((prev) => [...prev, ...files]);
    const { targetProps } = useFileDropTarget(stageFiles, allowAttachments);
    const { onPaste } = useFilePasteTarget(stageFiles, allowAttachments);

    const problem = !title.trim() && FIELD_MESSAGES.titleMissing;
    const handleSubmit = () => {
        if (problem) return false;
        const patch: CardFormPatch = {};
        let attachments: AttachmentDraft[] | undefined;
        let assigneeArg: Reference | null | undefined;
        if (mode === 'create') {
            patch.title = title.trim();
            patch.description = description;
            patch.color = color;
            if (drafts.length > 0) attachments = drafts;
            assigneeArg = assignee ?? undefined;
        } else {
            if (title !== initial.title) patch.title = title;
            if (description !== loadedDescription) patch.description = description;
            if (color !== initial.color) patch.color = color;
            if (draftsChanged) attachments = drafts;
            assigneeArg = assignee !== initial.assignee ? assignee : undefined;
        }
        return onSave(patch, attachments, assigneeArg);
    };

    return (
        <FormShell onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
            {/* The drop and paste targets take files anywhere on the form. */}
            <div onPaste={onPaste} className="flex min-h-0 flex-1 flex-col" {...targetProps}>
                {dialogTitle && (
                    <DialogHeader>
                        <DialogTitle>{dialogTitle}</DialogTitle>
                        {/* Radix requires a description on every DialogContent; the fields carry their own labels. */}
                        <DialogDescription className="sr-only">
                            Set the card's title, description and color.
                        </DialogDescription>
                    </DialogHeader>
                )}
                {/* Fields scroll so the footer stays pinned on short viewports. */}
                <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto py-4">
                    <TextField
                        label="Title"
                        value={title}
                        onChange={setTitle}
                        placeholder={placeholderTitle}
                        autoFocus
                        problem={problem}
                    />
                    <div className="grid gap-2">
                        <Label id={descriptionLabelId}>Description</Label>
                        <div className="rounded-md border border-input bg-transparent text-sm focus-within:ring-[3px] focus-within:ring-ring/50">
                            <LightEditor
                                content={initial.description}
                                onChange={setDescription}
                                onReady={({ html }) => {
                                    setLoadedDescription(html);
                                    setDescription(html);
                                }}
                                labelledBy={descriptionLabelId}
                                submitOnModEnter
                                taskList
                                placeholder={placeholderDescription}
                                containerClassName="relative flex flex-col min-h-[120px]"
                                className="px-3 py-2"
                            />
                        </div>
                    </div>
                    <AttachmentDraftChips
                        items={drafts}
                        onRemove={(i) => setDrafts((prev) => prev.filter((_, j) => j !== i))}
                    />
                    {/* min-w-0 keeps this row from widening the grid past the dialog, and on a phone the assignee wraps
                        to its own line. */}
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-4">
                        <div className="flex shrink-0 items-center gap-2">
                            <Label>Color</Label>
                            {/* The strong dot of each color, as the filter shows it: the pale ones a card stores look
                                alike in dark mode. */}
                            <div className="flex gap-1.5">
                                {EIGEN_STICKIES_COLORS[0].map((c) => (
                                    <ColorSwatch
                                        key={c.value}
                                        title={c.name}
                                        fill={softMark(c.value)}
                                        selected={c.value === color}
                                        aria-pressed={c.value === color}
                                        checkColor={readableTextColor(softMark(c.value))}
                                        onClick={() => setColor(c.value)}
                                        // The field being typed in keeps the focus.
                                        onMouseDown={(e) => e.preventDefault()}
                                    />
                                ))}
                            </div>
                        </div>
                        {members && me && (
                            <div className="flex min-w-0 items-center gap-2">
                                <Label>Assignee</Label>
                                <AssigneePicker value={assignee} onChange={setAssignee} members={members}>
                                    <button
                                        type="button"
                                        className="flex w-fit min-w-0 max-w-48 items-center gap-1.5 rounded-md border border-input bg-transparent px-2 py-1.5 text-sm hover:bg-muted"
                                    >
                                        {assignee ? (
                                            <AssigneeChip reference={assignee} />
                                        ) : (
                                            <span className="text-muted-foreground">Unassigned</span>
                                        )}
                                    </button>
                                </AssigneePicker>
                            </div>
                        )}
                    </div>
                </div>
                <FormFooter
                    pending={pending}
                    onCancel={onCancel}
                    submitLabel={submitLabel}
                    start={
                        <>
                            {allowAttachments && (
                                <>
                                    <TooltipButton
                                        icon={Paperclip}
                                        tooltipText="Add attachment"
                                        onClick={() => setPickerOpen(true)}
                                        type="button"
                                    />
                                    <DrivePickerWithUpload
                                        open={pickerOpen}
                                        onOpenChange={setPickerOpen}
                                        multiSelect
                                        multiple
                                        onPickFromDrive={(paths) => setDrafts((prev) => withDrivePicks(prev, paths))}
                                        onPickFromDevice={stageFiles}
                                    />
                                </>
                            )}
                            {onDelete && (
                                <TooltipButton icon={Trash2} tooltipText="Delete" onClick={onDelete} type="button" />
                            )}
                        </>
                    }
                />
            </div>
        </FormShell>
    );
}
