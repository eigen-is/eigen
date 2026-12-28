// The editor of an arrow label: a plain <textarea> placed over the label through the viewport transform and styled
// like the SVG <text> it becomes. A label is a plain string, so a rich-text editor would let HTML into it. A session
// commits exactly once, on Escape, a click elsewhere, blur or unmount, and the host decides what the text becomes.
// Enter inserts a newline, and the textarea's own undo covers the session.

import { getFontFamily } from '@workspace/lib/constants/fonts';
import type { Box } from '@workspace/lib/vector';
import { getLineHeightPx, labelText, MAX_ARROW_LABEL_BYTES } from '@workspace/lib/vector';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { isImeKey } from '../../hooks/is-ime-key';
import { loadVectorFont } from './text-measure';

type TextOverlayProps = {
    // The element's top-left corner and its box, in scene units. The box sets the rotation origin.
    x: number;
    y: number;
    width: number;
    height: number;
    angle: number;
    zoom: number;
    // The canvas container, whose clicks end the session and do nothing else.
    containerRef: React.RefObject<HTMLElement | null>;
    // The canvas's own boxToStyle, which places the overlay in the container's pixels.
    boxToStyle: (box: Box) => React.CSSProperties;
    initialText: string;
    fontSize: number;
    fontFamily: string;
    color: string;
    // Fires exactly once with the final text. The host decides what it becomes and measures it.
    onCommit: (text: string) => void;
};

export function TextOverlay({
    x,
    y,
    width,
    height,
    angle,
    zoom,
    containerRef,
    boxToStyle,
    initialText,
    fontSize,
    fontFamily,
    color,
    onCommit,
}: TextOverlayProps) {
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    // The textarea's latest value: it is uncontrolled, to keep the browser's own undo.
    const valueRef = useRef(initialText);
    const committedRef = useRef(false);

    // labelText caps the bytes and the lines as every peer's read does, so the stored label shows whole everywhere.
    const commit = useCallback(() => {
        if (committedRef.current) return;
        committedRef.current = true;
        onCommit(labelText(valueRef.current));
    }, [onCommit]);

    // An unmount commits too, so a route change or a dropped connection loses no text, through a ref so a new onCommit
    // doesn't. React's StrictMode, which Eigen doesn't use, would commit at once and lock the session.
    const commitRef = useRef(commit);
    commitRef.current = commit;
    useEffect(() => () => commitRef.current(), []);

    // The box grows to fit its text. The stored width and height come from measureVectorText, never from here.
    const grow = () => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        textarea.style.width = '0px';
        textarea.style.width = `${textarea.scrollWidth + 2}px`; // +2 leaves room for the caret at line end
        textarea.style.height = '0px';
        textarea.style.height = `${textarea.scrollHeight}px`;
    };

    useLayoutEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        grow();
        textarea.focus();
        // An existing label opens selected, so the first key replaces it, as in Excalidraw, Figma and tldraw.
        if (initialText) textarea.select();
        else textarea.setSelectionRange(0, 0);
    }, []);

    // A face loads only the unicode-range slices its text needs, and the host measures the label at commit, so they
    // load as the user types. An empty text matches no slice, so a fresh label loads the one with the space.
    const loadFont = (text: string) => {
        loadVectorFont(text || ' ', { fontSize, fontFamily })
            .then(grow)
            .catch(() => {});
    };
    useEffect(() => loadFont(valueRef.current), [fontSize, fontFamily]);

    // A click away commits, in the capture phase, so before the canvas or a panel acts on it. On the canvas it is
    // swallowed, so it never starts a marquee or places an element; a panel or toolbar still gets its click.
    useEffect(() => {
        const onPointerDown = (e: PointerEvent) => {
            const target = e.target instanceof Node ? e.target : null;
            if (textareaRef.current?.contains(target)) return;
            if (containerRef.current?.contains(target)) {
                e.preventDefault();
                e.stopPropagation();
            }
            commit();
        };
        document.addEventListener('pointerdown', onPointerDown, { capture: true });
        return () => document.removeEventListener('pointerdown', onPointerDown, { capture: true });
    }, [commit, containerRef]);

    const pos = boxToStyle({ x, y, width, height, angle });
    const lineHeightPx = getLineHeightPx(fontFamily, fontSize) * zoom;

    return (
        <textarea
            ref={textareaRef}
            aria-label="Arrow label"
            defaultValue={initialText}
            // Only a guard against a huge paste: it counts UTF-16 units, and commit() caps the bytes.
            maxLength={MAX_ARROW_LABEL_BYTES}
            wrap="off"
            spellCheck={false}
            className="pointer-events-auto absolute"
            style={{
                left: pos.left,
                top: pos.top,
                transform: angle ? `rotate(${angle}deg)` : undefined,
                // Rotate about the element's center, as the SVG does, in the textarea's own pixels.
                transformOrigin: `${(width * zoom) / 2}px ${(height * zoom) / 2}px`,
                boxSizing: 'content-box',
                margin: 0,
                padding: 0,
                border: 'none',
                outline: 'none',
                background: 'transparent',
                resize: 'none',
                overflow: 'hidden',
                whiteSpace: 'pre',
                color,
                fontFamily: getFontFamily(fontFamily),
                fontSize: `${fontSize * zoom}px`,
                lineHeight: `${lineHeightPx}px`,
                fontWeight: 400,
                textAlign: 'center',
                minWidth: '1px',
            }}
            onInput={(e) => {
                valueRef.current = e.currentTarget.value;
                grow();
                loadFont(valueRef.current);
            }}
            onKeyDown={(e) => {
                // Stopped, so the canvas doesn't also deselect.
                if (e.key === 'Escape' && !isImeKey(e.nativeEvent)) {
                    e.preventDefault();
                    e.stopPropagation();
                    commit();
                }
            }}
            onBlur={commit}
        />
    );
}
