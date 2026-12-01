// The editable box behind the in-cell editor and the formula bar. It reports its HTML on each input and on blur, and
// never writes HTML itself: openCellEditor and the formula helpers fill it, each escaping the cell's text.

import type React from 'react';
import { useCallback, useRef } from 'react';

type ContentEditableProps = Omit<React.HTMLAttributes<HTMLDivElement>, 'onChange'> & {
    innerRef?: (e: HTMLDivElement | null) => void;
    onChange?: (html: string, isBlur?: boolean) => void;
    onBlur?: (e: React.FocusEvent<HTMLDivElement, Element>) => void;
    allowEdit?: boolean;
};

export const ContentEditable: React.FC<ContentEditableProps> = ({
    innerRef,
    onChange,
    onBlur,
    allowEdit: allowEditProp,
    ...restProps
}) => {
    const lastHtml = useRef('');
    const root = useRef<HTMLDivElement | null>(null);

    const emitChange = useCallback(
        (_event: unknown, isBlur?: boolean) => {
            let html: string | undefined;

            if (root.current != null) {
                html = root.current.innerHTML;
            }
            if (onChange && html !== lastHtml.current) {
                onChange(html || '', isBlur);
            }
            lastHtml.current = html || '';
        },
        [onChange],
    );

    const allowEdit = allowEditProp ?? true;

    return (
        <div
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            {...restProps}
            ref={(e) => {
                root.current = e;
                innerRef?.(e);
            }}
            tabIndex={0}
            onInput={emitChange}
            onBlur={(e) => {
                emitChange(null, true);
                onBlur?.(e);
            }}
            contentEditable={allowEdit}
        />
    );
};
