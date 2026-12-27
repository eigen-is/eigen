// How a collaborator shows in a document: their caret and their selection, as Docs' Tiptap editor takes them, and the
// name chip for an editor that places it itself, such as the sheet overlay. The shared stylesheet holds the look.

const PRESENCE_LABEL_CLASS = 'collaboration-cursor__label';

type PresenceUser = {
    name: string;
    color: string;
};

// Builds the caret element Tiptap's CollaborationCaret.render expects: a vertical
// bar in the user's color with the name chip floating above it.
export function renderPresenceCaret({ name, color }: PresenceUser): HTMLElement {
    const cursor = document.createElement('span');
    cursor.className = 'collaboration-cursor__caret';
    cursor.style.borderColor = color;

    const label = document.createElement('div');
    label.className = PRESENCE_LABEL_CLASS;
    label.style.backgroundColor = color;
    label.append(name);

    // Word joiners keep the label from breaking the surrounding text run.
    cursor.append('\u2060', label, '\u2060');
    return cursor;
}

// The attributes Tiptap's CollaborationCaret.selectionRender expects, on the selected text or node. The name, which a
// peer picks, is drawn by the stylesheet, so it is escaped as a CSS string.
export function presenceSelection({ name, color }: PresenceUser) {
    return {
        class: 'ProseMirror-yjs-selection',
        style: `background-color: var(--peer-tint); --peer-color: ${color}; --peer-name: "${CSS.escape(name)}"`,
    };
}

// The name chip on its own, for editors that position their own selection box
// (the sheet overlay) rather than an inline caret.
export function PresenceLabel({ color, name }: PresenceUser) {
    return (
        <div className={PRESENCE_LABEL_CLASS} style={{ backgroundColor: color }}>
            {name}
        </div>
    );
}
