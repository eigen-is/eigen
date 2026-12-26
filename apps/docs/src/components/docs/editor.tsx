// The Docs editor page: the collaborative document opened from a route, drawn as one sheet of paper with its header
// and footer bands, its body and its notes, scaled to fit a narrow window, or, for a page-less doc, as a column of
// text at the reader's own width with room beside it for wide tables and images. Around the page it wires the
// toolbar and menus, the outline, the selection's properties panel or the comments column in its place, and search,
// all through the body's, a band's or an open story's editor, whichever holds the selection.

import type { Node } from '@tiptap/pm/model';
import { Selection } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/react';
import { EditorContent } from '@tiptap/react';
import { yUndoPluginKey } from '@tiptap/y-tiptap';
import { useCollabDoc, useYjsUndoHotkeys, useYjsUndoState } from '@workspace/lib/collab';
import { useCommentFilter, useCommentHover } from '@workspace/lib/comments';
import { useDocsTextWidth } from '@workspace/lib/docs';
import type { BandEdge, BandRoot, PageSetup, StoryNode } from '@workspace/lib/docs/eigendoc';
import {
    BAND_ROOTS,
    bandEdge,
    FIRST_PAGE_BAND,
    insertTextBox,
    normalStyleProperties,
    PAGE_ROOT,
    pagePx,
    pageStylesheet,
    readNormalStyle,
    readPageSetup,
    STYLE_ROOT,
} from '@workspace/lib/docs/eigendoc';
import { useDocCommentSearchHalf } from '@workspace/lib/search';
import type { CommentEntry } from '@workspace/lib/types/chat';
import type { EigenClipboardChartItem } from '@workspace/lib/types/clipboard';
import type { CardAttachmentDraft, CardFormPatch, CommentCard } from '@workspace/lib/types/comments';
import type { DrivePath } from '@workspace/lib/types/drive';
import { isImageMime } from '@workspace/lib/types/file-kinds';
import type { Reference } from '@workspace/lib/types/owner';
import { CardFormDialog } from '@workspace/ui/components/cards';
import { downloadChartImage } from '@workspace/ui/components/charts';
import { FollowedPointer, useFollow, useFollowMouse } from '@workspace/ui/components/collab';
import type { CommentContextMenuItem } from '@workspace/ui/components/comments';
import {
    CommentHoverCard,
    CommentLifecycleDialogs,
    CommentLifecycleMenuItems,
    CommentMenuItems,
    CommentsColumn,
    threadBlockTopPx,
    useCommentsColumn,
} from '@workspace/ui/components/comments';
import {
    ClipboardMenuItems,
    ContextMenuAnchor,
    DownloadImageMenuItem,
    DownloadOriginalImageMenuItem,
    MenuSections,
    useContextMenu,
} from '@workspace/ui/components/context-menu';
import { DrivePickerWithUpload } from '@workspace/ui/components/drive';
import { DropdownMenuItem } from '@workspace/ui/components/dropdown-menu';
import { CollabDocumentGate, Column, UnsyncedEditsGuard, useLayout } from '@workspace/ui/components/layout/app';
import { PropertyHistoryContext } from '@workspace/ui/components/properties-panel';
import { DocSearchProvider } from '@workspace/ui/components/search/doc-search-provider';
import { prefersReducedMotion } from '@workspace/ui/hooks/prefers-reduced-motion';
import { useDialogOpen, useMenuOpen } from '@workspace/ui/hooks/use-dialog-open';
import { useElementSize } from '@workspace/ui/hooks/use-element-size';
import { useFocusInDetail } from '@workspace/ui/hooks/use-focus-in-detail';
import { cn } from '@workspace/ui/lib/utils';
import { Trash2 } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { WebsocketProvider } from 'y-websocket';
import type * as Y from 'yjs';
import { ChartDataEditor, ChartPropertiesPanel } from './chart-properties-panel';
import { chartClipboardItem, pasteFromMenu, runClipboardCommand } from './clipboard';
import { useBandEditors, useDocEditor } from './doc-editor';
import { useDocMedia } from './doc-media';
import { EditorToolbar, keepEditorFocus } from './editor-toolbar';
import { equationMenuSections } from './equation-menu-sections';
import { EquationPropertiesPanel } from './equation-properties-panel';
import {
    addCommentAnchor,
    CommentMark,
    canAnchorComment,
    commentAnchorText,
    commentCardIdAt,
    nodeCommentCardId,
    removeCommentAnchors,
    reportCommentHover,
    selectCommentAnchor,
    updateCommentDecorations,
} from './extensions/comment-mark';
import type { EquationOptions } from './extensions/equation';
import { endCropping } from './extensions/figure-crop';
import type { FigureFrameOptions } from './extensions/figure-frame';
import { insertNote } from './extensions/footnote';
import { TextBoxContext } from './extensions/text-box';
import { pageScale } from './extensions/text-column';
import { FigurePropertiesPanel } from './figure-properties-panel';
import { FootnoteList } from './footnote-list';
import { useActiveComments } from './hooks/use-active-comments';
import { useOpenStory } from './hooks/use-open-story';
import { useOutlineShown } from './hooks/use-outline-shown';
import { useSelectionPanel } from './hooks/use-selection-panel';
import { cellBackground, selectCellCommands } from './hooks/use-toolbar-state';
import { useYMapRead } from './hooks/use-y-map-read';
import { FigureImageMenuItems } from './image-actions';
import type { DocLink } from './link-at';
import type { LinkDialogTarget } from './link-dialog';
import { LinkDialog, linkDialogTarget } from './link-dialog';
import { linkAtPointer, linkMenuSections } from './link-menu-sections';
import { updateNormalStyle } from './normal-style';
import { OutlineColumn } from './outline-sidebar';
import { BandControls, PageBands } from './page-band';
import type { PageNumberPreset } from './page-numbers';
import { applyPageNumberPreset } from './page-numbers';
import { createDocUndoManager, TEXT_WIDTHS, writePageSetup } from './page-setup';
import { PageSetupDialog } from './page-setup-dialog';
import { followedPage } from './page-view';
import { useProseMirrorSearchController } from './prosemirror-search-controller';
import { SearchHighlight } from './prosemirror-search-highlight';
import { tableMenuSections } from './table-menu-sections';
import { tableOfContentsMenuSections } from './table-of-contents-menu-sections';
import { TableOfContentsPropertiesPanel } from './table-of-contents-properties-panel';
import { TablePropertiesPanel } from './table-properties-panel';
import { TextBoxPropertiesPanel } from './text-box-properties-panel';

// What a cell's, an equation's or an image's right-click menu is about: the editor it is in and the comment card under
// the pointer.
type NodeMenuItem = { editor: Editor; comment: CommentContextMenuItem | null };
type TableMenuItem = NodeMenuItem & { cells: ReturnType<typeof selectCellCommands> & { cellBackground: string } };
type EquationMenuItem = NodeMenuItem & { display: boolean };

// Room an outline jump leaves above its heading, in screen pixels.
const JUMP_MARGIN = 24;
// A page-less doc's Full text width leaves this much beside the column, past the scroll box's own gutter, as Google's.
const FULL_WIDTH_GUTTER_PX = 48;
// Beside an open panel a page-less column narrows to end left of it, and moves left only once it is this narrow.
const PAGELESS_MIN_COLUMN_PX = 320;

export const CollaborativeEditor = ({
    path,
    canWrite,
    mediaFolderId,
    chatFolderId,
    onAccessDialogOpen,
    initialSearchTerm,
}: {
    path: DrivePath;
    canWrite: boolean;
    mediaFolderId: string | null;
    chatFolderId: string | null;
    onAccessDialogOpen: () => void;
    initialSearchTerm?: string;
}) => {
    // No undoScope: the editor builds its own UndoManager for y-prosemirror's history plugin.
    const {
        doc: yDoc,
        provider,
        offline,
        loaded,
        storageUnavailable,
        storageGone,
        loadError,
        unsyncedEdits,
    } = useCollabDoc({
        ownerId: path.ownerId,
        mountId: path.mountId,
        pathId: path.id,
    });

    return (
        <CollabDocumentGate
            collab={{ loaded, storageUnavailable, storageGone, loadError }}
            path={path}
            canWrite={canWrite}
        >
            {yDoc && (
                <>
                    <UnsyncedEditsGuard active={unsyncedEdits} />
                    <TiptapEditor
                        path={path}
                        yDoc={yDoc}
                        provider={provider}
                        canWrite={canWrite}
                        offline={offline}
                        unsyncedEdits={unsyncedEdits}
                        storageUnavailable={storageUnavailable}
                        mediaFolderId={mediaFolderId}
                        chatFolderId={chatFolderId}
                        onAccessDialogOpen={onAccessDialogOpen}
                        initialSearchTerm={initialSearchTerm}
                    />
                </>
            )}
        </CollabDocumentGate>
    );
};

const TiptapEditor = ({
    yDoc,
    provider,
    path,
    canWrite,
    offline,
    unsyncedEdits,
    storageUnavailable,
    mediaFolderId,
    chatFolderId,
    onAccessDialogOpen,
    initialSearchTerm,
}: {
    yDoc: Y.Doc;
    provider: WebsocketProvider | null;
    path: DrivePath;
    canWrite: boolean;
    offline: boolean;
    unsyncedEdits: boolean;
    storageUnavailable: boolean;
    mediaFolderId: string | null;
    chatFolderId: string | null;
    onAccessDialogOpen: () => void;
    initialSearchTerm?: string;
}) => {
    const media = useDocMedia(path);
    const [addOpen, setAddOpen] = useState(false);
    const [pendingMarkRange, setPendingMarkRange] = useState<{ from: number; to: number; text: string } | null>(null);
    const { isMobile } = useLayout();
    const outline = useOutlineShown(isMobile);
    const outlinePaneOpen = isMobile && outline.shown;
    const outlineOverlayShown = !isMobile && outline.shown;
    const [docHeight, setDocHeight] = useState(0);
    // The image panel's button and Format › Image › Replace image open the same picker.
    const [replacePickerOpen, setReplacePickerOpen] = useState(false);
    // The chart panel's Edit data and a double-click on a chart open one dialog, for the selected chart.
    const [chartDataOpen, setChartDataOpen] = useState(false);
    const closeChartData = useCallback(() => setChartDataOpen(false), []);
    const needsScaleRef = useRef(false);
    const documentRef = useRef<HTMLDivElement | null>(null);
    const scrollContainerRef = useRef<HTMLDivElement | null>(null);
    const pressedRef = useRef<EventTarget | null>(null);
    const handleAddCommentRef = useRef<(() => void) | null>(null);
    const openCommentRef = useRef((_cardId: string) => {});
    const toggleCommentsRef = useRef(() => {});
    const allCommentsRef = useRef<readonly CommentEntry[]>([]);
    const cardsRef = useRef<Readonly<Record<string, CommentCard>>>({});
    // The extensions keep the closures they were created with, so the figure, table, equation and table of contents
    // menus read this render's state here.
    const figureContextMenuRef = useRef<(node: Node, pos: number, event: React.MouseEvent) => void>(() => {});
    const tableContextMenuRef = useRef<(editor: Editor, pos: number, event: MouseEvent) => boolean>(() => false);
    const equationContextMenuRef = useRef<(editor: Editor, node: Node, pos: number, event: React.MouseEvent) => void>(
        () => {},
    );
    const tableOfContentsContextMenuRef = useRef<(editor: Editor, pos: number, event: MouseEvent) => void>(() => {});
    const selectionContextMenuRef = useRef<(event: MouseEvent) => boolean>(() => false);
    const editEquationRef = useRef(() => {});
    const openNoteRef = useRef((_pos: number) => {});
    const openBoxRef = useRef((_pos: number, _at: { left: number; top: number } | null) => {});
    const jumpToHeadingRef = useRef((_pos: number) => {});
    const insertFootnoteRef = useRef((): boolean => false);
    const leaveStoryRef = useRef(() => {});
    const [undoManager] = useState(() => createDocUndoManager(yDoc));
    const pageSetup = useYMapRead(yDoc.getMap(PAGE_ROOT), readPageSetup);
    const writeSetup = (from: PageSetup, to: PageSetup) => writePageSetup(yDoc, undoManager, from, to);
    const normalStyle = useYMapRead(yDoc.getMap(STYLE_ROOT), readNormalStyle);
    const { pageless } = pageSetup;
    const { textWidth, setTextWidth } = useDocsTextWidth();
    const [pageSetupOpen, setPageSetupOpen] = useState(false);
    // The page at 96 dpi, for the layout math below and the text column before the page mounts.
    const page = pagePx(pageSetup);
    // Only the text column has to stay clear of the panel; the page's right margin may tuck under it.
    const textColumnRight = page.width - page.margin.right;

    const commentMenuItem = (cardId: string | null): CommentContextMenuItem | null => {
        const card = cardId ? cardsRef.current[cardId] : undefined;
        if (!card) return null;
        const entry = allCommentsRef.current.find((c) => c.chatName === card.chatName);
        return { card, entry };
    };

    const [setScrollContainer, scrollSize] = useElementSize(scrollContainerRef);
    // The widths of what can lie over the page, each read off a probe, so they are known before it opens and follow
    // layout.css.
    const [setPanelProbe, { width: panelPx }] = useElementSize<HTMLDivElement>();
    const [setDetailProbe, { width: detailPx }] = useElementSize<HTMLDivElement>();
    const [setOutlineProbe, { width: outlinePx }] = useElementSize<HTMLDivElement>();

    // This measures the border box, which useElementSize does not. It also stays quiet while the page is unscaled,
    // so a doc that needs no scaling never re-renders when it grows.
    const setDocumentEl = useCallback((el: HTMLDivElement | null) => {
        documentRef.current = el;
        if (!el) return;
        const observer = new ResizeObserver(() => {
            // Only the scaled branch reads docHeight; the effect below seeds it on the way in.
            if (!needsScaleRef.current) return;
            const height = el.offsetHeight;
            if (height === 0) return;
            setDocHeight(height);
        });
        observer.observe(el);
        return () => {
            documentRef.current = null;
            observer.disconnect();
        };
    }, []);

    const openComment = (cardId: string) => openCommentRef.current(cardId);

    // The body's images, charts and text boxes open their card and the one figure menu.
    const figureFrame: FigureFrameOptions = {
        onOpenComment: openComment,
        onContextMenu: (...args) => figureContextMenuRef.current(...args),
    };
    // Every editor's equations open the one Equation panel and menu.
    const equation: Omit<EquationOptions, 'onOpenComment'> = {
        onEdit: isMobile ? undefined : () => editEquationRef.current(),
        onContextMenu: (...args) => equationContextMenuRef.current(...args),
    };
    // Every editor's tables of contents open the one menu. Only the body's jumps: a note's lists the note's headings.
    const tableOfContentsMenu = {
        onContextMenu: (target: Editor, pos: number, event: MouseEvent) =>
            tableOfContentsContextMenuRef.current(target, pos, event),
    };
    const editor = useDocEditor(
        {
            media,
            yDoc,
            provider,
            editable: canWrite,
            target: { undoManager, cardIds: () => new Set(Object.keys(cardsRef.current)) },
            figure: { ...figureFrame, crop: !isMobile },
            chart: { ...figureFrame, onEditData: () => setChartDataOpen(true) },
            equation: { ...equation, onOpenComment: openComment },
            table: { onContextMenu: (...args) => tableContextMenuRef.current(...args) },
            footnote: { onOpen: (pos) => openNoteRef.current(pos), onInsert: () => insertFootnoteRef.current() },
            textBox: { ...figureFrame, onOpen: (pos, at) => openBoxRef.current(pos, at) },
            tableOfContents: { ...tableOfContentsMenu, onJump: (pos) => jumpToHeadingRef.current(pos) },
            extensions: [
                SearchHighlight,
                CommentMark.configure({
                    onCommentClick: openComment,
                    onCommentContextMenu: (cardId, event) => {
                        const item = commentMenuItem(cardId);
                        if (item) commentContextMenu.openAt(item, event.clientX, event.clientY);
                    },
                    onSelectionContextMenu: (event) => selectionContextMenuRef.current(event),
                    onAddComment: () => handleAddCommentRef.current?.(),
                    onToggleComments: () => toggleCommentsRef.current(),
                }),
            ],
        },
        [isMobile],
    );
    // The body's editor is built anew on a switch to or from a phone, and an upload settles into whichever holds the
    // doc then.
    const editorRef = useRef<Editor | null>(null);
    editorRef.current = editor;
    const followed = useMemo(() => followedPage(editor, provider, scrollContainerRef), [editor, provider]);
    const follow = useFollow(provider, followed.view);
    const mouseHandlers = useFollowMouse(provider, follow.publishes, followed.mouseAt);

    // The band being edited in place, kept in state rather than read from the focused editor, because a menu takes the
    // focus when it opens. When Different first page goes off, the first page's band hands over to the other pages'.
    const bandsAllowed = canWrite && !isMobile;
    const [editingBand, setEditingBand] = useState<BandRoot | null>(null);
    // A page-less doc draws no bands, so a switch to it, a collaborator's too, leaves the one being edited.
    if (editingBand && (!bandsAllowed || pageless)) setEditingBand(null);
    else if (editingBand && !pageSetup.differentFirstPage && editingBand !== bandEdge(editingBand)) {
        setEditingBand(bandEdge(editingBand));
    }
    // Esc puts the caret back where it was in the body.
    const leaveBand = () => {
        setEditingBand(null);
        editor.commands.focus();
    };
    const bands = useBandEditors({
        media,
        yDoc,
        provider,
        editable: canWrite,
        editing: editingBand,
        onLeave: leaveBand,
        equation,
        table: { onContextMenu: (...args) => tableContextMenuRef.current(...args) },
    });
    // One live editor for each kind of story, kept as long as the doc is open. The footnote's holds whichever note is
    // open, and the text box's draws in the box itself.
    const storyEditorOptions = (story: StoryNode) => ({
        media,
        yDoc,
        provider: null,
        editable: canWrite,
        target: { body: () => editorRef.current, onLeave: () => leaveStoryRef.current(), story },
        equation,
        tableOfContents: tableOfContentsMenu,
    });
    const noteEditor = useDocEditor(storyEditorOptions('footnote'));
    const boxEditor = useDocEditor(storyEditorOptions('textBox'));
    const storyEditors = useMemo(() => ({ footnote: noteEditor, textBox: boxEditor }), [noteEditor, boxEditor]);
    const story = useOpenStory(editor, storyEditors, bandsAllowed);
    leaveStoryRef.current = story.leave;
    const openStory = (pos: number, at: { left: number; top: number } | null) => {
        endCropping(activeEditor);
        setEditingBand(null);
        story.open(pos, { focus: true, at, selection: null });
    };
    openNoteRef.current = (pos) => {
        if (bandsAllowed) openStory(pos, null);
    };
    // A box opens where a note does. On a phone and for a viewer it is selected instead, as no story opens there.
    openBoxRef.current = (pos, at) => {
        if (bandsAllowed) openStory(pos, at);
        else editor.commands.setNodeSelection(pos);
    };
    // Google's Insert › Footnote: the reference after the selection, its note open with the caret in it. Where no
    // note opens, a viewer's and a phone's, none goes in, or ⌘⌥F on a phone would leave a note nobody can edit.
    const insertFootnote = () => {
        const pos = bandsAllowed ? insertNote(editor) : null;
        if (pos !== null) openNoteRef.current(pos);
        return pos !== null;
    };
    insertFootnoteRef.current = insertFootnote;
    // Word's Insert › Text box: a box in the flow after the selection, open with the caret in it. Where no story
    // opens, a viewer's and a phone's, none goes in.
    const insertBox = () => {
        const { tr } = editor.state;
        const pos = bandsAllowed ? insertTextBox(tr) : null;
        if (pos === null) return;
        editor.view.dispatch(tr.scrollIntoView());
        openStory(pos, null);
    };
    const storyEditor = story.editor;
    const openBox = story.anchor?.type === 'textBox' ? story.anchor : null;
    const textBoxContext = useMemo(() => ({ anchor: openBox, editor: boxEditor }), [openBox, boxEditor]);
    const activeEditor = editingBand ? bands[editingBand] : (storyEditor ?? editor);
    // The selection's own scroll stops as soon as the heading shows, at the bottom, so this scrolls to a small margin
    // below the top of the view. It waits a frame for the editor a phone's pane hid to be drawn again.
    const jumpToHeading = (pos: number) => {
        setEditingBand(null);
        story.close();
        if (isMobile) outline.close();
        editor.commands.focus(pos + 1, { scrollIntoView: false });
        requestAnimationFrame(() => {
            const heading = editor.view.nodeDOM(pos);
            const scroller = scrollContainerRef.current;
            if (!(heading instanceof Element) || !scroller) return;
            const top = heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
            scroller.scrollBy({ top: top - JUMP_MARGIN });
        });
    };
    jumpToHeadingRef.current = jumpToHeading;
    // A double-click puts the caret where it was, a menu at the band's end.
    const enterBand = (root: BandRoot, at?: { left: number; top: number }) => {
        endCropping(activeEditor);
        story.close();
        setEditingBand(root);
        const band = bands[root];
        band.commands.focus((at && band.view.posAtCoords(at)?.pos) ?? 'end');
    };
    // Page 1's header tops the long page, and the other pages' footer ends it.
    const entryBand = (edge: BandEdge) =>
        edge === 'header' && pageSetup.differentFirstPage ? FIRST_PAGE_BAND.header : edge;
    const applyPreset = (preset: PageNumberPreset) => {
        applyPageNumberPreset(bands, preset, pageSetup, writeSetup);
        enterBand(entryBand(preset.band));
    };
    // An image goes where the caret is and settles into that editor: a band's lives as long as the doc, and the body's
    // is read again once the upload lands. A story's settles in the body, which holds every story.
    const insertTarget = editingBand
        ? () => bands[editingBand]
        : storyEditor
          ? () => storyEditor
          : () => editorRef.current;
    const settleTarget = storyEditor ? () => editorRef.current : insertTarget;

    // A note's and a text box's history is the body's.
    const history = editingBand
        ? (yUndoPluginKey.getState(bands[editingBand].state)?.undoManager ?? null)
        : undoManager;
    // From the undo manager's own events: it moves an undone step onto the redo stack after the transaction that undid
    // it, so an editor transaction reads the stacks too early.
    const { canUndo, canRedo } = useYjsUndoState(history, canWrite);
    const dialogOpen = useDialogOpen();
    const menuOpen = useMenuOpen();
    const focusInDetail = useFocusInDetail();
    // For the focus beside the page, such as on a panel's button. The page, comment boxes and text fields have an undo of
    // their own, which ignoreInputs leaves them. The find bar undoes for its buttons too, and marks the key as taken. An
    // open menu may belong to a field with unsaved text, such as an equation's, which an undo would drop.
    useYjsUndoHotkeys(history, canWrite && !dialogOpen && !menuOpen && !focusInDetail, {
        ignoreInputs: true,
        ignoreDefaultPrevented: true,
    });

    const handleAddComment = () => {
        if (!chatFolderId) return;
        const { from, to } = editor.state.selection;
        const text = commentAnchorText(editor.state.doc, from, to);
        if (!text.trim()) return;
        setPendingMarkRange({ from, to, text });
        setAddOpen(true);
    };
    handleAddCommentRef.current = canWrite && chatFolderId ? handleAddComment : null;

    const activeComments = useActiveComments(editor);
    const { lifecycle, column } = useCommentsColumn({
        ownerId: path.ownerId,
        mountId: path.mountId,
        pathId: path.id,
        chatFolderId,
        mediaFolderId,
        doc: yDoc,
        activeCardIds: activeComments.ids,
        ready: activeComments.ready,
        // A list row, an activity row and a landing select the comment's anchor in the body, and scroll it level with
        // the comment's block in the thread beside it, whose top is the scroller's.
        reveal: (cardId, growPx) => {
            if (!selectCommentAnchor(editor, cardId)) return;
            setEditingBand(null);
            const scroller = scrollContainerRef.current;
            if (!scroller) return;
            const { view, state } = editor;
            const { from, $from } = state.selection;
            const start = view.coordsAtPos(from);
            const behavior = prefersReducedMotion() ? 'auto' : 'smooth';
            scroller.scrollTo({
                top: scroller.scrollTop + start.top - scroller.getBoundingClientRect().top - threadBlockTopPx(),
                behavior,
            });
            // A wide table scrolls sideways on its own, just far enough to show the anchor.
            const { node } = view.domAtPos(from);
            const table = (node instanceof Element ? node : node.parentElement)?.closest('.tableWrapper');
            if (!table) return;
            const inTable = (clientX: number) =>
                (clientX - table.getBoundingClientRect().left) / pageScale(view.dom) + table.scrollLeft;
            const end = view.coordsAtPos(from + ($from.nodeAfter?.nodeSize ?? 0), -1);
            const least = inTable(end.right) - (table.clientWidth - growPx);
            table.scrollTo({ left: Math.min(inTable(start.left), Math.max(table.scrollLeft, least)), behavior });
        },
    });
    const { allComments, cards, createCard, members, assignedCount } = lifecycle;
    // A comment's own anchor, such as its highlighted text, opens its thread without a reveal, so the caret stays where
    // the click put it.
    openCommentRef.current = lifecycle.setOpenCardId;
    toggleCommentsRef.current = column.toggleComments;

    const { selectionPanel, equationFieldRef, editEquation, insertEquation } = useSelectionPanel(
        activeEditor,
        isMobile,
        column.close,
    );
    editEquationRef.current = editEquation;

    // The page owns the filter, so it survives when the comments column closes and opens again.
    const commentFilter = useCommentFilter('open');
    const commentHover = useCommentHover();
    allCommentsRef.current = allComments;
    cardsRef.current = cards;

    const commentContextMenu = useContextMenu<CommentContextMenuItem>();
    const selectionContextMenu = useContextMenu<{ link: DocLink | null; comment: boolean }>();
    // A writer's right-click on a link, or on text a comment can anchor to; anywhere else the browser's own menu shows.
    selectionContextMenuRef.current = (event) => {
        const link = canWrite ? linkAtPointer(editor, event) : null;
        const comment = handleAddCommentRef.current != null && canAnchorComment(editor.state);
        if (!link && !comment) return false;
        selectionContextMenu.openAt({ link, comment }, event.clientX, event.clientY);
        return true;
    };
    const selectionItem = selectionContextMenu.item;
    const menuLink = selectionItem?.link;
    const [linkDialog, setLinkDialog] = useState<(LinkDialogTarget & { open: boolean }) | null>(null);
    const figureContextMenu = useContextMenu<{
        picture: boolean;
        imagePath: DrivePath | undefined;
        chart: EigenClipboardChartItem | null;
        comment: CommentContextMenuItem | null;
    }>();
    // Opens only when a row will render; otherwise the browser's own menu shows.
    figureContextMenuRef.current = (node, pos, event) => {
        const imagePath = media.resolveMediaPath(node.attrs.mediaName ?? '');
        const chart = node.type.name === 'chart' ? chartClipboardItem(node) : null;
        const comment = commentMenuItem(nodeCommentCardId(node));
        if (!canWrite && !imagePath && !chart && !comment) return;
        // Selected first, so Add comment anchors to it.
        editor.commands.setNodeSelection(pos);
        const picture = node.type.name === 'figure';
        figureContextMenu.handleContextMenu(event, { picture, imagePath, chart, comment });
    };
    const menuChart = figureContextMenu.item?.chart;
    // Only the body's images, charts and text boxes open this menu, and a comment anchors on each.
    const figureComment = { editor, comment: figureContextMenu.item?.comment ?? null };

    // A writer's table and equation menus, about what was right-clicked in `editor`: the body's, the band's being
    // edited or the open story's. A viewer, and a band not being edited, keep the browser's.
    const tableContextMenu = useContextMenu<TableMenuItem>();
    tableContextMenuRef.current = (target, pos, event) => {
        if (!target.isEditable) return false;
        // A right-click inside the selection keeps it, so a cell selection merges; elsewhere the caret goes there.
        const { state } = target;
        if (!state.selection.ranges.some(({ $from, $to }) => $from.pos <= pos && pos <= $to.pos)) {
            target.view.dispatch(state.tr.setSelection(Selection.near(state.doc.resolve(pos))));
        }
        const cells = { ...selectCellCommands(target, true), cellBackground: cellBackground(target.state) };
        const comment = commentMenuItem(commentCardIdAt(event.target));
        tableContextMenu.openAt({ editor: target, cells, comment }, event.clientX, event.clientY);
        return true;
    };
    const equationContextMenu = useContextMenu<EquationMenuItem>();
    equationContextMenuRef.current = (target, node, pos, event) => {
        if (!target.isEditable) return;
        // Selected as a click selects it, which opens its panel.
        target.chain().setNodeSelection(pos).setMeta('pointer', true).run();
        const comment = commentMenuItem(nodeCommentCardId(node));
        equationContextMenu.handleContextMenu(event, { editor: target, display: node.attrs.display === true, comment });
    };
    // Edit equation opens the panel once the menu has closed, or the menu would hand the focus back from its field.
    const afterEquationMenuRef = useRef<(() => void) | null>(null);
    const tableOfContentsContextMenu = useContextMenu<Editor>();
    tableOfContentsContextMenuRef.current = (target, pos, event) => {
        if (!target.isEditable) return;
        // Selected as any press selects it, so the menu's rows act on it and its panel opens.
        event.preventDefault();
        target.commands.setNodeSelection(pos);
        tableOfContentsContextMenu.openAt(target, event.clientX, event.clientY);
    };

    const handleSaveNew = useCallback(
        async (patch: CardFormPatch, attachments?: CardAttachmentDraft[], assignee?: Reference | null) => {
            if (!pendingMarkRange) return;
            await createCard({ title: pendingMarkRange.text, ...patch, attachments, assignee }, (created) =>
                addCommentAnchor(editor, pendingMarkRange, created.id),
            );
            setPendingMarkRange(null);
            setAddOpen(false);
        },
        [editor, pendingMarkRange, createCard],
    );

    // A comment highlights its text in its card's color until it is resolved, and the open one in the find bar's mark,
    // so the body's decorations learn all three whenever a card, a comment or the open thread changes.
    const openCardId = lifecycle.openCard?.id ?? null;
    useEffect(() => {
        const resolved = new Set<string>();
        const colorMap = new Map<string, string>();
        for (const cardId of activeComments.ids) {
            const card = cards[cardId];
            if (!card) continue;
            if (card.color) colorMap.set(cardId, card.color);
            const entry = allComments.find((c) => c.chatName === card.chatName);
            if (entry?.status === 'resolved') resolved.add(cardId);
        }
        updateCommentDecorations(editor, { resolvedIds: resolved, colorMap, openId: openCardId });
    }, [editor, cards, allComments, activeComments.ids, openCardId]);

    const docSearchController = useProseMirrorSearchController(editor, canWrite);
    // Find searches the body, so ⌘F leaves a band.
    const handleSearchOpenChange = (open: boolean) => {
        if (open) setEditingBand(null);
        column.onSearchOpenChange(open);
    };
    const commentSearchHalf = useDocCommentSearchHalf(path.ownerId, path.mountId, path.id);

    // The properties panels follow the editor that has the selection. A chart's edits its data through the body's undo
    // manager, so a note's chart opens none.
    const showSidebar =
        !isMobile &&
        (column.open ||
            (canWrite && selectionPanel !== 'document' && (selectionPanel !== 'chart' || activeEditor === editor)));
    // The right slot's width: a properties panel's or the comments list's, or a thread's while one is open. The slot is
    // an absolute overlay, so it covers all of the scroll box's content box but its p-4 gutter.
    const slotPx = column.open && column.width === 'detail' ? detailPx : panelPx;
    const panelIntrusionPx = slotPx - 16;
    // Past this the panel clears the centered page outright and every value below is pinned, so the math stops there.
    const panelClearWidth = 2 * (textColumnRight + panelIntrusionPx) - page.width;
    // A phone lays nothing over the page, and its probes are as wide as the screen.
    const containerWidth = isMobile ? scrollSize.width : Math.min(scrollSize.width, panelClearWidth);

    // Slide the centered page left by its overlap with the panel; only shrink once the slack runs out.
    const centeredSlack = Math.max(0, (containerWidth - page.width) / 2);
    const panelLeft = containerWidth - panelIntrusionPx;
    const panelOverlap = showSidebar ? Math.max(0, centeredSlack + textColumnRight - panelLeft) : 0;
    const canShift = containerWidth > 0 && panelOverlap <= centeredSlack;
    const canvasShift = canShift ? panelOverlap : 0;
    const canvasScale =
        containerWidth === 0 ? 1 : Math.min(1, containerWidth / page.width, canShift ? 1 : panelLeft / textColumnRight);
    // A page-less doc never scales: its column is laid out at the reader's width instead.
    const needsScale = !pageless && canvasScale < 1;

    // An open panel or the outline narrows a page-less column, then the panel moves it left below the floor. The room
    // right of it is the breakout strip a wide table scrolls in and a wide image grows into (--breakout).
    const room = scrollSize.width;
    const widest = isMobile ? room : (TEXT_WIDTHS[textWidth].px ?? room - 2 * FULL_WIDTH_GUTTER_PX);
    // The outline is an absolute overlay too. It covers the scroll box's p-4 gutter as well, which a page-less column
    // keeps as room between the outline and the text.
    const roomStart = outlineOverlayShown ? outlinePx : 0;
    const roomEdge = showSidebar ? room - panelIntrusionPx : room;
    const centeredWidth = Math.min(widest, room);
    const centeredLeft = (room - centeredWidth) / 2;
    const clearLeft = Math.max(centeredLeft, roomStart);
    const clearRight = Math.min(centeredLeft + centeredWidth, roomEdge);
    const columnWidth = Math.max(Math.min(centeredWidth, PAGELESS_MIN_COLUMN_PX), clearRight - clearLeft);
    const columnLeft = Math.max(0, Math.min(clearLeft, roomEdge - columnWidth));
    const breakout = Math.max(0, roomEdge - columnLeft - columnWidth);
    const breakoutProperty: Record<string, string> = pageless ? { '--breakout': `${breakout}px` } : {};
    // On paper the @page rule draws the margins, as for pages, so the column is laid out for the screen only.
    const pagelessColumn =
        room > 0
            ? `width: ${columnWidth}px; margin-left: ${columnLeft}px`
            : `width: 100%; max-width: ${widest > 0 ? `${widest}px` : 'none'}; margin: 0 auto`;
    const pagelessStylesheet = `@media screen { [data-document][data-pageless] { ${pagelessColumn}; padding: 48px 0 96px; } }`;

    // The document observer stays quiet while unscaled, so seed the height on the way in.
    useLayoutEffect(() => {
        needsScaleRef.current = needsScale;
        if (needsScale && documentRef.current) setDocHeight(documentRef.current.offsetHeight);
    }, [needsScale]);

    // A new object on each render, which usePaletteDocSearch stabilizes, so a hit sees the current cards.
    const commentSearch = { ...commentSearchHalf, reveal: column.openChat };
    const commentsColumn = column.open && (
        <CommentsColumn
            column={column}
            lifecycle={lifecycle}
            path={path}
            canWrite={canWrite}
            filter={commentFilter}
            activeComments={activeComments}
            commentContextMenu={commentContextMenu}
        />
    );

    // A node's comment rows: the card's under the pointer, else Add comment where one anchors, which is in the body
    // only. The card's Delete goes last, with the node's own.
    const commentRows = (item: NodeMenuItem, anchors: boolean) => (
        <CommentLifecycleMenuItems
            lifecycle={lifecycle}
            item={item.comment}
            canWrite={canWrite}
            onAddComment={item.editor === editor && chatFolderId && anchors ? handleAddComment : undefined}
            part="rows"
        />
    );
    const commentDelete = (item: NodeMenuItem) => (
        <CommentLifecycleMenuItems
            lifecycle={lifecycle}
            item={item.comment}
            canWrite={canWrite}
            onDelete={lifecycle.requestDelete}
            part="delete"
        />
    );
    const tableItem = tableContextMenu.item;
    const tableRows = tableItem && tableMenuSections(tableItem.editor, tableItem.cells);
    const equationItem = equationContextMenu.item;
    const equationRows =
        equationItem &&
        equationMenuSections(
            equationItem.editor,
            equationItem.display,
            isMobile
                ? undefined
                : () => {
                      afterEquationMenuRef.current = editEquation;
                  },
        );

    const tableOfContentsItem = tableOfContentsContextMenu.item;
    // An open comments or activity column holds the slot the table of contents panel needs.
    const tableOfContentsRows =
        tableOfContentsItem && tableOfContentsMenuSections(tableOfContentsItem, isMobile ? undefined : column.close);

    const bandControls = editingBand && (
        <BandControls
            band={editingBand}
            editor={bands[editingBand]}
            setup={pageSetup}
            onSetupChange={writeSetup}
            onPageSetup={() => setPageSetupOpen(true)}
            onDifferentFirstPage={(differentFirstPage) => {
                writeSetup(pageSetup, { ...pageSetup, differentFirstPage });
                // Ticked, what was typed stays the other pages' and the caret goes into page 1's new band, as in
                // Google.
                const edge = bandEdge(editingBand);
                if (differentFirstPage) enterBand(FIRST_PAGE_BAND[edge]);
                else if (editingBand !== edge) enterBand(edge);
            }}
            onPageNumbers={applyPreset}
            onRemove={() => {
                bands[editingBand].commands.clearContent();
                leaveBand();
            }}
        />
    );

    return (
        <>
            <div className="flex h-full w-full overflow-hidden">
                {/* Hiding takes the find bar with it: it floats in this wrapper, outside the pane's Column. */}
                <div
                    className={cn('flex-1 min-w-0 h-full', ((isMobile && column.open) || outlinePaneOpen) && 'hidden')}
                >
                    <DocSearchProvider
                        controller={docSearchController}
                        commentSearch={commentSearch}
                        initialSearchTerm={initialSearchTerm}
                        onOpenChange={handleSearchOpenChange}
                        rightSlot={!showSidebar ? undefined : column.open ? column.width : 'panel'}
                        // These don't focus the editor, so the focus stays in the bar and the user can keep replacing
                        // after ⌘Z.
                        onUndo={() => editor.commands.undo()}
                        onRedo={() => editor.commands.redo()}
                    >
                        <Column
                            id="doc-editor"
                            width="flex"
                            toolbarBorder="always"
                            toolbar={
                                <EditorToolbar
                                    editor={activeEditor}
                                    body={editor}
                                    path={path}
                                    canWrite={canWrite}
                                    offline={offline}
                                    unsyncedEdits={unsyncedEdits}
                                    storageUnavailable={storageUnavailable}
                                    canUndo={canUndo}
                                    canRedo={canRedo}
                                    pageSetup={pageSetup}
                                    onPageSetupChange={writeSetup}
                                    onPageSetup={() => setPageSetupOpen(true)}
                                    onUpdateNormalStyle={
                                        editingBand || story.anchor
                                            ? undefined
                                            : () => updateNormalStyle(yDoc, undoManager, editor, normalStyle)
                                    }
                                    onAccessDialogOpen={onAccessDialogOpen}
                                    // Always offered: the column lies over the page on a desktop and fills a phone.
                                    onToggleComments={column.toggleComments}
                                    commentsOpen={column.commentsOpen}
                                    closeColumn={column.close}
                                    onToggleActivity={column.toggleActivity}
                                    activityOpen={column.activityOpen}
                                    assignedCommentCount={assignedCount}
                                    onImageUpload={
                                        mediaFolderId
                                            ? (file) => media.uploadImage(insertTarget, file, settleTarget)
                                            : undefined
                                    }
                                    onImagePickFromDrive={
                                        mediaFolderId
                                            ? (paths) => media.insertFromDrive(insertTarget, paths)
                                            : undefined
                                    }
                                    onReplaceImage={() => setReplacePickerOpen(true)}
                                    onLink={() => setLinkDialog({ ...linkDialogTarget(activeEditor), open: true })}
                                    // Comments anchor in the body only, and a band's or a note's equation comes from a
                                    // paste or a Word file, which its panel edits: Insert grays both out there.
                                    onAddComment={chatFolderId ? handleAddComment : undefined}
                                    onInsertEquation={insertEquation}
                                    onInsertFootnote={bandsAllowed ? insertFootnote : undefined}
                                    onInsertTextBox={bandsAllowed ? insertBox : undefined}
                                    inStory={!!story.anchor}
                                    onEnterBand={
                                        bandsAllowed && !pageless ? (edge) => enterBand(entryBand(edge)) : undefined
                                    }
                                    onPageNumbers={bandsAllowed && !pageless ? applyPreset : undefined}
                                    outlineShown={outline.shown}
                                    onToggleOutline={outline.toggle}
                                />
                            }
                        >
                            <div className="h-full relative overflow-hidden">
                                {/* The page box, and on paper the @page margins in its place. The printed clone
                                    matches it too. */}
                                <style>
                                    {pageStylesheet(pageSetup, '[data-document]')}
                                    {pageless && `\n${pagelessStylesheet}`}
                                </style>
                                {/* Isolated, so the outline and the panels after it cover the arrow of the person you
                                    follow. */}
                                <div className="relative isolate h-full">
                                    <div
                                        ref={setScrollContainer}
                                        className={cn(
                                            'h-full w-full overflow-y-scroll p-4',
                                            // A page-less doc has no paper, so the whole view is its white, in dark mode
                                            // too.
                                            pageless ? 'eigen-paper bg-white' : 'bg-muted',
                                            needsScale && 'overflow-x-hidden',
                                        )}
                                        {...mouseHandlers}
                                        onPointerDownCapture={(e) => {
                                            pressedRef.current = e.target;
                                        }}
                                        onClick={(e) => {
                                            // Safari gives a drag from the page to the grey a click here, which began there.
                                            const pressed = pressedRef.current ?? e.target;
                                            pressedRef.current = null;
                                            // A press in the text changes the selection, which ends a crop too.
                                            if (
                                                pressed instanceof Element &&
                                                !activeEditor.view.dom.contains(pressed)
                                            ) {
                                                endCropping(activeEditor);
                                            }
                                            if (pressed === scrollContainerRef.current && !editingBand) {
                                                editor.commands.blur();
                                            }
                                        }}
                                        // A press outside an edited band or an open story keeps the caret, as it would
                                        // focus nothing and Esc and typing would reach nothing. One in the body leaves.
                                        onMouseDown={
                                            story.anchor && !editingBand
                                                ? (e) => {
                                                      const target = e.target;
                                                      if (
                                                          !(target instanceof Element) ||
                                                          !e.currentTarget.contains(target) ||
                                                          e.defaultPrevented ||
                                                          story.editor?.view.dom.contains(target)
                                                      ) {
                                                          return;
                                                      }
                                                      if (target.closest('[data-page-body]')) story.close();
                                                      else e.preventDefault();
                                                  }
                                                : editingBand
                                                  ? (e) => {
                                                        const target = e.target;
                                                        if (
                                                            !(target instanceof Element) ||
                                                            !e.currentTarget.contains(target)
                                                        ) {
                                                            return;
                                                        }
                                                        if (target.closest('[data-page-body]')) {
                                                            setEditingBand(null);
                                                            return;
                                                        }
                                                        const pressed = BAND_ROOTS.find((root) =>
                                                            bands[root].view.dom.contains(target),
                                                        );
                                                        if (pressed === editingBand) return;
                                                        e.preventDefault();
                                                        if (pressed)
                                                            enterBand(pressed, { left: e.clientX, top: e.clientY });
                                                    }
                                                  : undefined
                                        }
                                    >
                                        <div
                                            data-document="true"
                                            data-pageless={pageless || undefined}
                                            className={cn(
                                                // eigen-paper keeps the page light, in dark mode too, and isolate makes
                                                // the figures behind the text draw on the paper, at every scale.
                                                'eigen-paper isolate grid grid-rows-[auto_1fr_auto_auto] bg-white',
                                                pageless
                                                    ? 'min-h-full'
                                                    : 'rounded-lg shadow-sm shadow-transparent print:shadow-none',
                                                !pageless && !needsScale && 'min-h-full m-auto',
                                            )}
                                            ref={setDocumentEl}
                                            // The doc's Normal, which the body and the bands draw unformatted text in.
                                            style={{
                                                ...normalStyleProperties(normalStyle),
                                                ...breakoutProperty,
                                                ...(needsScale
                                                    ? {
                                                          transform: `scale(${canvasScale})`,
                                                          transformOrigin: 'top left',
                                                          marginBottom: -(1 - canvasScale) * docHeight,
                                                      }
                                                    : !pageless &&
                                                      canvasShift > 0 && {
                                                          transform: `translateX(${-canvasShift}px)`,
                                                      }),
                                            }}
                                        >
                                            {!pageless && (
                                                <PageBands
                                                    edge="header"
                                                    editors={bands}
                                                    setup={pageSetup}
                                                    editing={editingBand}
                                                    onEnter={
                                                        bandsAllowed
                                                            ? (root, at) => enterBand(root ?? entryBand('header'), at)
                                                            : undefined
                                                    }
                                                    controls={bandControls}
                                                />
                                            )}
                                            <TextBoxContext.Provider value={textBoxContext}>
                                                {/* On a parent, as EditorContent draws its node views' portals beside its
                                                    own div, where a React event from a figure's mark never reaches it. */}
                                                <div
                                                    className="contents"
                                                    onMouseOver={(e) => reportCommentHover(editor, commentHover, e)}
                                                    onMouseLeave={() => commentHover.report(null)}
                                                    onMouseDown={() => commentHover.report(null)}
                                                >
                                                    <EditorContent
                                                        editor={editor}
                                                        data-page-body
                                                        className="row-start-2 h-full min-w-0 tiptap-wrapper"
                                                    />
                                                </div>
                                            </TextBoxContext.Provider>
                                            <FootnoteList
                                                body={editor}
                                                note={noteEditor}
                                                open={story.anchor}
                                                onOpen={bandsAllowed ? openStory : undefined}
                                            />
                                            {!pageless && (
                                                <PageBands
                                                    edge="footer"
                                                    editors={bands}
                                                    setup={pageSetup}
                                                    editing={editingBand}
                                                    onEnter={
                                                        bandsAllowed
                                                            ? (root, at) => enterBand(root ?? entryBand('footer'), at)
                                                            : undefined
                                                    }
                                                    controls={bandControls}
                                                />
                                            )}
                                        </div>
                                    </div>
                                    <FollowedPointer provider={provider} follow={follow} place={followed.placeMouse} />
                                </div>
                                <div aria-hidden className="invisible absolute inset-x-0 top-0 h-0">
                                    <div ref={setPanelProbe} className="app-panel" />
                                    <div ref={setDetailProbe} className="app-detail" />
                                    <div ref={setOutlineProbe} className="app-sidebar" />
                                </div>
                                {/* The stable gutter ends the panel left of the scrollbar. The outline lies over the page's left
                                    side, so it moves no page. */}
                                {(showSidebar || outlineOverlayShown) && (
                                    <div className="pointer-events-none absolute inset-0 overflow-hidden [scrollbar-gutter:stable]">
                                        {outlineOverlayShown && (
                                            <div className="pointer-events-auto absolute inset-y-0 left-0">
                                                <OutlineColumn
                                                    editor={editor}
                                                    onJump={jumpToHeading}
                                                    onClose={outline.close}
                                                />
                                            </div>
                                        )}
                                        {showSidebar && (
                                            <div className="pointer-events-auto absolute inset-y-0 right-0">
                                                {column.open ? (
                                                    commentsColumn
                                                ) : (
                                                    <PropertyHistoryContext.Provider value={history}>
                                                        {selectionPanel === 'figure' ? (
                                                            <FigurePropertiesPanel
                                                                editor={activeEditor}
                                                                onReplaceImage={() => setReplacePickerOpen(true)}
                                                            />
                                                        ) : selectionPanel === 'chart' ? (
                                                            <ChartPropertiesPanel
                                                                editor={editor}
                                                                undoManager={undoManager}
                                                                onEditData={() => setChartDataOpen(true)}
                                                            />
                                                        ) : selectionPanel === 'textBox' ? (
                                                            <TextBoxPropertiesPanel editor={activeEditor} />
                                                        ) : selectionPanel === 'equation' ? (
                                                            <EquationPropertiesPanel
                                                                editor={activeEditor}
                                                                fieldRef={equationFieldRef}
                                                            />
                                                        ) : selectionPanel === 'tableOfContents' ? (
                                                            <TableOfContentsPropertiesPanel
                                                                editor={activeEditor}
                                                                pageless={pageless}
                                                            />
                                                        ) : (
                                                            <TablePropertiesPanel editor={activeEditor} />
                                                        )}
                                                    </PropertyHistoryContext.Provider>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        </Column>
                    </DocSearchProvider>
                </div>

                {isMobile && commentsColumn}
                {outlinePaneOpen && <OutlineColumn editor={editor} onJump={jumpToHeading} onClose={outline.close} />}
            </div>

            <DrivePickerWithUpload
                open={replacePickerOpen}
                onOpenChange={setReplacePickerOpen}
                title="Replace image"
                canPick={(item) => isImageMime(item.mimeType)}
                onPickFromDrive={(paths) => media.replaceFromDrive(insertTarget, paths)}
                onPickFromDevice={(files) => files[0] && media.replaceImage(insertTarget, files[0], settleTarget)}
                accept="image/*"
            />

            {chartDataOpen && <ChartDataEditor editor={editor} undoManager={undoManager} onClose={closeChartData} />}

            <CardFormDialog
                open={addOpen}
                onOpenChange={(open) => {
                    setAddOpen(open);
                    if (!open) setPendingMarkRange(null);
                }}
                initialTitle={pendingMarkRange?.text ?? ''}
                onSave={handleSaveNew}
                allowAttachments={!!mediaFolderId}
                members={members}
                dialogTitle="New comment"
                submitLabel="Add comment"
            />

            <CommentHoverCard
                hover={commentHover}
                cards={cards}
                entries={allComments}
                side="bottom"
                isCardDeleted={lifecycle.isCardDeleted}
                onOpenCard={openComment}
            />

            <CommentLifecycleDialogs
                lifecycle={lifecycle}
                canWrite={canWrite}
                commentContextMenu={commentContextMenu}
                onDelete={(cardId) => removeCommentAnchors(editor, cardId)}
            />

            <ContextMenuAnchor contextMenu={figureContextMenu}>
                <MenuSections
                    clipboard={
                        <ClipboardMenuItems
                            onCut={canWrite ? () => runClipboardCommand(editor, 'cut') : undefined}
                            onCopy={() => runClipboardCommand(editor, 'copy')}
                        />
                    }
                    image={canWrite && figureContextMenu.item?.picture && <FigureImageMenuItems editor={editor} />}
                    output={
                        (figureContextMenu.item?.imagePath || menuChart) && (
                            <>
                                <DownloadOriginalImageMenuItem path={figureContextMenu.item?.imagePath} />
                                <DownloadImageMenuItem
                                    onDownload={menuChart ? () => downloadChartImage(menuChart) : undefined}
                                />
                            </>
                        )
                    }
                    collaborate={commentRows(figureComment, true)}
                    destructive={
                        <>
                            {canWrite && (
                                <DropdownMenuItem
                                    variant="destructive"
                                    onClick={() => editor.chain().focus().deleteSelection().run()}
                                >
                                    <Trash2 className="h-4 w-4" /> Delete
                                </DropdownMenuItem>
                            )}
                            {commentDelete(figureComment)}
                        </>
                    }
                />
            </ContextMenuAnchor>

            <ContextMenuAnchor contextMenu={tableContextMenu}>
                {tableItem && tableRows && (
                    <MenuSections
                        {...tableRows}
                        clipboard={
                            <ClipboardMenuItems
                                onCut={() => runClipboardCommand(tableItem.editor, 'cut')}
                                onCopy={() => runClipboardCommand(tableItem.editor, 'copy')}
                                onPaste={() => void pasteFromMenu(tableItem.editor)}
                            />
                        }
                        collaborate={commentRows(tableItem, canAnchorComment(tableItem.editor.state))}
                        destructive={
                            <>
                                {tableRows.destructive}
                                {commentDelete(tableItem)}
                            </>
                        }
                    />
                )}
            </ContextMenuAnchor>

            <ContextMenuAnchor
                contextMenu={equationContextMenu}
                onCloseAutoFocus={(e) => {
                    const after = afterEquationMenuRef.current;
                    afterEquationMenuRef.current = null;
                    e.preventDefault();
                    if (after) after();
                    else equationContextMenu.restoreFocus();
                }}
            >
                {equationItem && equationRows && (
                    <MenuSections
                        {...equationRows}
                        clipboard={
                            <ClipboardMenuItems
                                onCut={() => runClipboardCommand(equationItem.editor, 'cut')}
                                onCopy={() => runClipboardCommand(equationItem.editor, 'copy')}
                            />
                        }
                        collaborate={commentRows(equationItem, true)}
                        destructive={
                            <>
                                {equationRows.destructive}
                                {commentDelete(equationItem)}
                            </>
                        }
                    />
                )}
            </ContextMenuAnchor>

            <ContextMenuAnchor contextMenu={tableOfContentsContextMenu}>
                {tableOfContentsItem && tableOfContentsRows && (
                    <MenuSections
                        {...tableOfContentsRows}
                        clipboard={
                            <ClipboardMenuItems
                                onCut={() => runClipboardCommand(tableOfContentsItem, 'cut')}
                                onCopy={() => runClipboardCommand(tableOfContentsItem, 'copy')}
                            />
                        }
                    />
                )}
            </ContextMenuAnchor>

            <ContextMenuAnchor contextMenu={selectionContextMenu}>
                {selectionItem && (
                    <MenuSections
                        {...(menuLink &&
                            linkMenuSections(editor, menuLink, () =>
                                setLinkDialog({ editor, ...menuLink, open: true }),
                            ))}
                        collaborate={
                            selectionItem.comment && (
                                <CommentMenuItems
                                    item={null}
                                    onAddComment={() => {
                                        handleAddCommentRef.current?.();
                                        selectionContextMenu.close();
                                    }}
                                />
                            )
                        }
                    />
                )}
            </ContextMenuAnchor>

            <PageSetupDialog
                open={pageSetupOpen}
                onOpenChange={setPageSetupOpen}
                onCloseAutoFocus={keepEditorFocus(activeEditor)}
                setup={pageSetup}
                canWrite={canWrite}
                onSetupChange={writeSetup}
                // A phone's column is its screen.
                textWidth={isMobile ? undefined : textWidth}
                onTextWidthChange={isMobile ? undefined : setTextWidth}
            />

            {linkDialog && (
                <LinkDialog
                    {...linkDialog}
                    onOpenChange={(open) => setLinkDialog({ ...linkDialog, open })}
                    onCloseAutoFocus={keepEditorFocus(linkDialog.editor)}
                />
            )}
        </>
    );
};
