// The contenteditable div both cell editors type into, the in-cell editor and the formula bar's fx box. Only a person's
// input reports a change, never a blur or markup our own code writes. It never writes HTML itself: openCellEditor and
// the formula helpers fill it, each escaping the cell's text.

import type React from 'react';

type ContentEditableProps = React.ComponentProps<'div'> & {
    allowEdit: boolean;
};

export const ContentEditable: React.FC<ContentEditableProps> = ({ allowEdit, ...restProps }) => (
    <div
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        {...restProps}
        tabIndex={0}
        contentEditable={allowEdit}
    />
);
