// The box a chat message is typed in, such as under a chat room, and the box a sent message is edited in place: plain
// text, line breaks and a pill for each person picked, sent as a mention token, with the lists that complete an
// @-mention, a slash command and the person it names. Enter hands the message to the host, such as the composer, which
// reads, clears and refills the box through its handle. The person a command such as a whisper names is always a
// pill: a typed address of someone in the chat becomes one, and an address of anyone else is refused.

import type { JSONContent } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Slice } from '@tiptap/pm/model';
import type { EditorState } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { commandNeedsSpace, SLASH_COMMANDS } from '@workspace/lib/chat';
import type { RoomMember } from '@workspace/lib/types/chat';
import type { ContactSuggestion } from '@workspace/lib/types/contact';
import type { Reference } from '@workspace/lib/types/owner';
import { cleanAddress } from '@workspace/lib/validation';
import type React from 'react';
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isFilesOnlyClipboard } from '../../hooks/use-file-paste-target';
import type { SuggestionKey } from '../../hooks/use-suggestions';
import { useSuggestions } from '../../hooks/use-suggestions';
import { ChatPlayerSuggest } from './chat-player-suggest';
import { ChatSlashSuggest } from './chat-slash-suggest';
import { getSlashTargetQuery, takesPerson } from './chat-utils';
import { MentionPill } from './mention-pill';
import { docToMessage, MENTION_PILL, mentionPill, messageToDoc } from './message-text';

export type MessageEditorHandle = {
    // The message as it is stored, a typed person made a pill first. Null, with the reason shown, when that person is
    // nobody in the chat.
    read: () => string | null;
    // Empties the box and returns what it held, for putBack. Undo goes back to neither.
    clear: () => JSONContent;
    // Into an empty box only, so a message the user has started since stays.
    putBack: (doc: JSONContent) => void;
    focus: () => void;
};

type MessageEditorProps = {
    label: string;
    placeholder?: string;
    // The stored text the box opens on, read as it mounts.
    initialText?: string;
    roomMembers: readonly RoomMember[];
    viewer: Reference | undefined;
    // Off for an edit, which runs no command.
    offersCommands?: boolean;
    autoFocus: boolean;
    onChange: (text: string) => void;
    onSubmit: () => void;
    // A key the lists left, before Enter submits. True when the host took it.
    onKeyDown?: (event: KeyboardEvent, text: string) => boolean | undefined;
    // Given, Esc is the box's own, inside a dialog too.
    onEscape?: () => void;
    onBlur?: () => void;
};

const EXTENSIONS = [
    StarterKit.configure({
        blockquote: false,
        bold: false,
        bulletList: false,
        code: false,
        codeBlock: false,
        dropcursor: false,
        gapcursor: false,
        heading: false,
        horizontalRule: false,
        italic: false,
        link: false,
        listItem: false,
        listKeymap: false,
        orderedList: false,
        strike: false,
        trailingNode: false,
        underline: false,
    }),
    MentionPill,
];

const EMPTY_DOC: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] };
const SPACE: JSONContent = { type: 'text', text: ' ' };

export const MessageEditor = forwardRef<MessageEditorHandle, MessageEditorProps>(function MessageEditor(
    {
        label,
        placeholder,
        initialText = '',
        roomMembers,
        viewer,
        offersCommands = true,
        autoFocus,
        onChange,
        onSubmit,
        onKeyDown,
        onEscape,
        onBlur,
    },
    ref,
) {
    const [text, setText] = useState(initialText);
    const [mention, setMention] = useState<MentionQuery | null>(null);
    const [refusal, setRefusal] = useState<string | null>(null);

    // The editor binds its callbacks once, as it is created, so they reach this render's handlers through here.
    const latest = useRef<EditorCallbacks>({ keyDown: () => false, update: () => {}, blur: () => {} });
    const [content] = useState(() => messageToDoc(initialText, roomMembers));
    const editorProps = useMemo(
        () => ({
            attributes: {
                role: 'combobox',
                'aria-multiline': 'true',
                // The editors' sheet gives a paragraph its line height outside Tailwind's layers, so only an important
                // class on the paragraph sets it.
                class: 'min-w-0 rounded-lg border bg-background px-3 py-2.5 text-sm [&_p]:leading-[1.125]! focus:outline-none focus:ring-1 focus:ring-ring min-h-[40px] max-h-[120px] overflow-y-auto',
            },
            // Before the keymaps, and on a phone too, where ProseMirror hands Return on only here.
            handleKeyDown: (_view: unknown, event: KeyboardEvent) => latest.current.keyDown(event),
            // Declined, a files-only paste goes on to the host's attach flow.
            handlePaste: (_view: unknown, event: ClipboardEvent) =>
                event.clipboardData != null && isFilesOnlyClipboard(event.clipboardData),
            // ProseMirror's own reader drops blank lines.
            clipboardTextParser: (pasted: string, _context: unknown, _plain: boolean, view: EditorView) =>
                new Slice(
                    view.state.schema.nodeFromJSON(messageToDoc(pasted.replace(/\r\n?/g, '\n'), [])).content,
                    1,
                    1,
                ),
        }),
        [],
    );
    const editor = useEditor({
        extensions: EXTENSIONS,
        content,
        editorProps,
        onUpdate: () => latest.current.update(),
        onSelectionUpdate: ({ editor: current }) => setMention(findMentionQuery(current.state)),
        onBlur: () => latest.current.blur(),
    });

    // Makes a typed person a pill once a space ends it, or at Enter. Returns the text of one who is nobody in the chat.
    const pillTypedTarget = (atEnter: boolean): string | null => {
        const target = findTypedTarget(editor.state.doc);
        if (!target || !(target.ended || atEnter)) return null;
        const typed = cleanAddress(target.text);
        const member = roomMembers.find((m) => cleanAddress(m.email) === typed);
        if (!member) return target.text;
        // The space that ended it goes in again after the pill, so the caret stays after the space.
        const pill = mentionPill(member.ref, roomMembers);
        const person = target.ended ? [pill, SPACE] : [pill];
        editor.commands.insertContentAt({ from: target.from, to: target.to + (target.ended ? 1 : 0) }, person);
        return null;
    };

    const handleUpdate = () => {
        pillTypedTarget(false);
        const next = docToMessage(editor.state.doc);
        setText(next);
        setMention(findMentionQuery(editor.state));
        setRefusal(null);
        onChange(next);
    };

    const slashTarget = offersCommands ? getSlashTargetQuery(text) : null;

    // The @ list holds the room's members only, each with a reference. In a command's target, such as `/invite @gr`,
    // the person goes in as the target list would put them.
    const pickMention = ({ ref, email }: ContactSuggestion) => {
        if (!mention || !ref) return;
        const person = slashTarget?.mode === 'contacts' ? { type: 'text', text: email } : mentionPill(ref, roomMembers);
        editor.chain().focus().insertContentAt({ from: mention.from, to: mention.to }, [person, SPACE]).run();
    };
    // Shift+Enter commits an @-mention but is a line break in the slash lists below. With no matches, Enter sends
    // `@foo` as typed, where a commit on the empty list would strip it.
    const atSuggest = useSuggestions({
        visible: mention !== null,
        onSelect: pickMention,
        acceptShiftEnter: true,
        passthroughWhenEmpty: true,
    });

    const trimmed = text.trim();
    const slashQuery = offersCommands && trimmed.startsWith('/') && !trimmed.includes(' ') ? trimmed : null;
    const slashListVisible = slashQuery !== null && !SLASH_COMMANDS.includes(slashQuery);
    const pickCommand = (command: string) => {
        const filled = command + (commandNeedsSpace(command) ? ' ' : '');
        editor.chain().setContent(messageToDoc(filled, [])).focus('end').run();
    };
    const slashSuggest = useSuggestions({
        visible: slashListVisible,
        onSelect: pickCommand,
        passthroughWhenEmpty: true,
    });

    const targetListVisible = slashTarget !== null && !slashListVisible;
    const otherMembers = roomMembers.filter((m) => m.ref !== viewer);
    // The person goes in after the command's first space, in place of all that follows: a pill for someone in the
    // chat, and for /invite the address as text.
    const pickTarget = ({ ref, email }: ContactSuggestion) => {
        const { doc } = editor.state;
        const head = doc.firstChild?.firstChild;
        if (!head?.isText) return;
        const space = head.textContent.indexOf(' ');
        if (space <= 0) return;
        const target =
            ref && slashTarget?.mode === 'members' ? mentionPill(ref, roomMembers) : { type: 'text', text: email };
        const person = slashTarget?.appendSpace ? [target, SPACE] : [target];
        editor
            .chain()
            .focus()
            .insertContentAt({ from: space + 2, to: doc.content.size - 1 }, person)
            .run();
    };
    const targetSuggest = useSuggestions({
        visible: targetListVisible,
        onSelect: pickTarget,
        passthroughWhenEmpty: true,
    });

    // A target list and the @-mention list can both match, as in `/whisper @al`. The target goes first, so Tab or
    // Enter commits the member and not the @-prefixed username.
    const listsTake = (event: SuggestionKey) =>
        slashSuggest.handleKeyDown(event) || targetSuggest.handleKeyDown(event) || atSuggest.handleKeyDown(event);

    const handleKeyDown = (event: KeyboardEvent): boolean => {
        if (event.key === 'Escape') return false;
        if (listsTake(event)) return true;
        // The browser leaves a pill alone, or deletes it a piece at a time, so Backspace takes it whole here.
        const { $from, empty } = editor.state.selection;
        const pill = $from.nodeBefore;
        if (event.key === 'Backspace' && empty && pill?.type.name === MENTION_PILL) {
            return editor.commands.deleteRange({ from: $from.pos - pill.nodeSize, to: $from.pos });
        }
        if (onKeyDown?.(event, text)) return true;
        if (event.key === 'Enter' && !event.shiftKey) {
            onSubmit();
            return true;
        }
        return false;
    };

    // A dialog hears Escape on the document first and marks it handled when the box owns it, and ProseMirror skips a
    // handled key. So Escape is taken here, on its way up from the editor.
    const handleEscape = (event: React.KeyboardEvent) => {
        if (event.key !== 'Escape' || listsTake(event) || !onEscape) return;
        event.preventDefault();
        onEscape();
    };

    useLayoutEffect(() => {
        latest.current = { keyDown: handleKeyDown, update: handleUpdate, blur: () => onBlur?.() };
    });

    useImperativeHandle(ref, () => ({
        read: () => {
            const nobody = pillTypedTarget(true);
            if (nobody === null) return docToMessage(editor.state.doc).trim();
            setRefusal(`${nobody} is not in this chat. Pick a person from the list.`);
            return null;
        },
        clear: () => {
            const held = editor.getJSON();
            editor.chain().setMeta('addToHistory', false).setContent(EMPTY_DOC).run();
            return held;
        },
        putBack: (doc) => {
            if (editor.isDestroyed || !editor.isEmpty) return;
            editor.chain().setMeta('addToHistory', false).setContent(doc).run();
        },
        focus: () => {
            if (!editor.isDestroyed) editor.commands.focus();
        },
    }));

    // Never on a peer's message or as the window comes back, which would pull the focus from where the user is.
    useEffect(() => {
        if (autoFocus) editor.commands.focus('end');
    }, [autoFocus, editor]);

    // The dialog's Escape guard reads these from the element a key goes to, so they sit on the editable element.
    const expanded = slashSuggest.isActive || targetSuggest.isActive || atSuggest.isActive;
    useEffect(() => {
        const dom = editor.view.dom;
        dom.setAttribute('aria-label', label);
        dom.setAttribute('aria-expanded', String(expanded));
        dom.toggleAttribute('data-owns-escape', onEscape !== undefined);
        if (placeholder) dom.setAttribute('data-placeholder', placeholder);
        else dom.removeAttribute('data-placeholder');
    }, [editor, label, expanded, onEscape, placeholder]);

    return (
        <div className="flex-1 min-w-0" onKeyDown={handleEscape}>
            <ChatPlayerSuggest
                query={mention?.query ?? ''}
                roomMembers={roomMembers}
                onSelect={pickMention}
                visible={atSuggest.open}
                selectedIndex={atSuggest.selectedIndex}
                onItemsChange={atSuggest.onItemsChange}
                includeContacts={false}
            />
            {targetSuggest.open && slashTarget && (
                <ChatPlayerSuggest
                    query={slashTarget.query}
                    roomMembers={slashTarget.mode === 'contacts' ? [] : otherMembers}
                    onSelect={pickTarget}
                    visible
                    selectedIndex={targetSuggest.selectedIndex}
                    onItemsChange={targetSuggest.onItemsChange}
                    includeContacts={slashTarget.mode === 'contacts'}
                />
            )}
            <ChatSlashSuggest
                query={slashQuery ?? ''}
                onSelect={pickCommand}
                visible={slashSuggest.open}
                selectedIndex={slashSuggest.selectedIndex}
                onItemsChange={slashSuggest.onItemsChange}
            />
            {refusal && (
                <p role="alert" className="mb-1 text-xs text-destructive">
                    {refusal}
                </p>
            )}
            <EditorContent editor={editor} />
        </div>
    );
});

type EditorCallbacks = { keyDown: (event: KeyboardEvent) => boolean; update: () => void; blur: () => void };

type MentionQuery = { query: string; from: number; to: number };

// A pill reads as a letter here, so an @ right after one opens no list and no query runs across one.
const PILL_LETTER = String.fromCharCode(0xfffc);

// The @-mention being typed at the caret: an @ at the start of a line or after whitespace, a comma or a period, so an
// address being typed opens nothing.
function findMentionQuery(state: EditorState): MentionQuery | null {
    const { $from, empty } = state.selection;
    if (!empty) return null;
    const before = $from.parent.textBetween(0, $from.parentOffset, undefined, (leaf) =>
        leaf.type.name === MENTION_PILL ? PILL_LETTER : '\n',
    );
    const at = before.lastIndexOf('@');
    if (at === -1 || (at > 0 && !/[\s,.]/.test(before[at - 1]))) return null;
    const query = before.slice(at + 1);
    if (/\s/.test(query) || query.includes(PILL_LETTER)) return null;
    return { query, from: $from.pos - query.length - 1, to: $from.pos };
}

type TypedTarget = { from: number; to: number; text: string; ended: boolean };

// The person a command names while it is still typed text, such as the address after `/whisper `.
function findTypedTarget(doc: ProseMirrorNode): TypedTarget | null {
    const head = doc.firstChild?.firstChild;
    if (!head?.isText) return null;
    const command = /^\/(\S+) /.exec(head.textContent);
    if (!command || !takesPerson(command[1].toLowerCase())) return null;
    const rest = head.textContent.slice(command[0].length);
    const end = rest.indexOf(' ');
    const typed = end === -1 ? rest : rest.slice(0, end);
    if (!typed) return null;
    const from = 1 + command[0].length;
    return { from, to: from + typed.length, text: typed, ended: end !== -1 };
}
