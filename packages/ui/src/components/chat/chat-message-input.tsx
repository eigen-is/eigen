// The composer under a chat room or a comment thread: the message box, the files staged with it and the buttons
// beside it. It clears as soon as a message goes, and the room's send handler decides where it goes. If that send
// fails, or a slash command is refused, the text, its pills and the files come back. A command that runs in the
// browser leaves the files it had no use for. A whisper with files waits until they are removed.

import { rethrowUntoasted } from '@workspace/lib/api-error';
import type { AttachmentDraft, RoomMember, SendOutcome } from '@workspace/lib/types/chat';
import type { Reference } from '@workspace/lib/types/owner';
import { Paperclip, Send } from 'lucide-react';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useFileDropTarget } from '../../hooks/use-file-drop-target';
import { useFilePasteTarget } from '../../hooks/use-file-paste-target';
import { AttachmentDraftChips } from '../attachment/attachment-draft-chips';
import { TooltipButton } from '../layout/toolbar/tooltip-button';
import { isWhisper } from './chat-utils';
import type { MessageEditorHandle } from './message-editor';
import { MessageEditor } from './message-editor';

export type ChatMessageInputHandle = {
    addFiles: (files: File[]) => void;
};

type ChatMessageInputProps = {
    onSend: (rawContent: string, files?: File[]) => Promise<SendOutcome>;
    disabled: boolean;
    readOnly: boolean;
    placeholder: string;
    roomMembers: readonly RoomMember[];
    viewer: Reference | undefined;
    // Each change hands the box the focus back, such as when the user's edit of a message ends.
    focusTrigger: number;
    onKeyDown?: (e: KeyboardEvent, content: string) => boolean | undefined;
    onAttachClick: () => void;
    driveAttachments: readonly AttachmentDraft[];
    onRemoveDriveAttachment: (attachment: AttachmentDraft) => void;
    // On, the box takes the focus as it opens. Off, it does so only after the user's own send or edit, such as in a
    // comment thread a link opened beside a document.
    autoFocus?: boolean;
    // Hears whether the box holds something unsent, and false as it goes.
    onDraftChange?: (hasDraft: boolean) => void;
};

export const ChatMessageInput = forwardRef<ChatMessageInputHandle, ChatMessageInputProps>(function ChatMessageInput(
    {
        onSend,
        disabled,
        readOnly,
        placeholder,
        roomMembers,
        viewer,
        focusTrigger,
        onKeyDown,
        onAttachClick,
        driveAttachments,
        onRemoveDriveAttachment,
        autoFocus = true,
        onDraftChange,
    },
    ref,
) {
    const [content, setContent] = useState('');
    const [files, setFiles] = useState<File[]>([]);
    const boxRef = useRef<MessageEditorHandle>(null);

    const stageFiles = useCallback((staged: File[]) => setFiles((prev) => [...prev, ...staged]), []);

    useImperativeHandle(ref, () => ({ addFiles: stageFiles }), [stageFiles]);

    const hasAttachments = files.length > 0 || driveAttachments.length > 0;
    const hasDraft = content.trim() !== '' || hasAttachments;
    const whispersFiles = hasAttachments && isWhisper(content);
    const canSend = hasDraft && !whispersFiles && !disabled;

    useEffect(() => {
        if (!hasDraft || !onDraftChange) return;
        onDraftChange(true);
        return () => onDraftChange(false);
    }, [hasDraft, onDraftChange]);

    // Only when the trigger changes: never on a peer's message or as the window comes back.
    const shownTrigger = useRef(focusTrigger);
    useEffect(() => {
        if (focusTrigger === shownTrigger.current) return;
        shownTrigger.current = focusTrigger;
        boxRef.current?.focus();
    }, [focusTrigger]);

    const handleSend = () => {
        const box = boxRef.current;
        if (!canSend || !box) return;
        const message = box.read();
        if (message === null) return;
        const sent = box.clear();
        // The box cleared at once, so the user may have started the next message.
        const restoreFiles = () => setFiles((next) => (next.length > 0 ? next : files));
        onSend(message, files.length > 0 ? files : undefined)
            .then((outcome) => {
                if (outcome === 'refused') boxRef.current?.putBack(sent);
                if (outcome !== 'sent') restoreFiles();
            })
            .catch((error: unknown) => {
                boxRef.current?.putBack(sent);
                restoreFiles();
                rethrowUntoasted(error);
            });
        setFiles([]);
        setTimeout(() => boxRef.current?.focus(), 0);
    };

    const { targetProps } = useFileDropTarget(stageFiles, !disabled);
    const { onPaste } = useFilePasteTarget(stageFiles, !disabled);

    if (readOnly) {
        return (
            <div className="border-t app-gutter-x py-3">
                <p className="text-xs text-muted-foreground text-center py-2">You have read-only access to this chat</p>
            </div>
        );
    }

    return (
        <div className="border-t app-gutter-x py-3" {...targetProps} onPaste={onPaste}>
            <AttachmentDraftChips
                items={[...driveAttachments, ...files]}
                className="mb-2"
                onRemove={(i) => {
                    if (i < driveAttachments.length) onRemoveDriveAttachment(driveAttachments[i]);
                    else setFiles((prev) => prev.filter((_, f) => f !== i - driveAttachments.length));
                }}
            />
            {whispersFiles && (
                <p role="alert" className="mb-1 text-xs text-destructive">
                    A whisper can't carry files. Remove them to send it.
                </p>
            )}
            <div className="flex items-end gap-2 relative">
                {/* mb-1 centers it on a one-line box, 40px tall, and it stays at the bottom as the box grows. */}
                <TooltipButton
                    icon={Paperclip}
                    tooltipText="Add attachment"
                    className="mb-1 shrink-0"
                    onClick={onAttachClick}
                    disabled={disabled}
                />
                <MessageEditor
                    ref={boxRef}
                    label={placeholder}
                    placeholder={placeholder}
                    roomMembers={roomMembers}
                    viewer={viewer}
                    autoFocus={autoFocus}
                    onChange={setContent}
                    onSubmit={handleSend}
                    onKeyDown={onKeyDown}
                />
                <TooltipButton
                    icon={Send}
                    tooltipText="Send"
                    variant="default"
                    className="shrink-0 h-10 w-10"
                    onClick={handleSend}
                    disabled={!canSend}
                />
            </div>
        </div>
    );
});
