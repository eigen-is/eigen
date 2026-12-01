// The contenteditable div both cell editors type into, the in-cell editor and the formula bar's fx box. It reports a
// change only when its markup differs from the last report, on input and once more on blur, so an editor can tell a
// blur's report from a keystroke's. It never writes HTML itself: openCellEditor and the formula helpers fill it, each
// escaping the cell's text.

import type React from 'react';
import { useRef } from 'react';

type ContentEditableProps = Omit<React.HTMLAttributes<HTMLDivElement>, 'onChange'> & {
    innerRef: (e: HTMLDivElement | null) => void;
    onChange: (isBlur: boolean) => void;
    allowEdit: boolean;
};

export const ContentEditable: React.FC<ContentEditableProps> = ({
    innerRef,
    onChange,
    onBlur,
    allowEdit,
    ...restProps
}) => {
    const lastHtml = useRef('');
    const root = useRef<HTMLDivElement | null>(null);

    const emitChange = (isBlur: boolean) => {
        const html = root.current?.innerHTML ?? '';
        if (html !== lastHtml.current) onChange(isBlur);
        lastHtml.current = html;
    };

    return (
        <div
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            {...restProps}
            ref={(e) => {
                root.current = e;
                innerRef(e);
            }}
            tabIndex={0}
            onInput={() => emitChange(false)}
            onBlur={(e) => {
                emitChange(true);
                onBlur?.(e);
            }}
            contentEditable={allowEdit}
        />
    );
};
