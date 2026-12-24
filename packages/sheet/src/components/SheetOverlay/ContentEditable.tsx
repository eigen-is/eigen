// The contenteditable div both cell editors type into, the in-cell editor and the formula bar's fx box, which hold the
// same edit. A person's input in one goes from here into the other; a blur or markup our own code writes is no input. It
// never writes HTML itself: openCellEditor and the formula helpers fill it, each escaping the cell's text.

import type React from 'react';
import { useContext } from 'react';
import { WorkbookContext } from '../../context';
import { editedCellLook, handleFormulaInput, loadCellFont } from '../../state';

type ContentEditableProps = Omit<React.ComponentProps<'div'>, 'onInput' | 'onCompositionEnd'> & {
    allowEdit: boolean;
    // The other editor, which shows the same edit.
    copyToRef: { readonly current: HTMLDivElement | null };
};

export const ContentEditable: React.FC<ContentEditableProps> = ({ allowEdit, copyToRef, ...restProps }) => {
    const { getContext, setContext } = useContext(WorkbookContext);

    const onInput = (e: React.SyntheticEvent<HTMLDivElement>) => {
        const editor = e.currentTarget;
        const input = e.nativeEvent instanceof InputEvent ? e.nativeEvent : null;
        // A composition goes on, and a drag inside the editor still has to drop its text.
        const finished = !input?.isComposing && input?.inputType !== 'deleteByDrag';
        setContext((draftCtx) => {
            // A press in the other editor can end a composition here: its caret stays, as it has this text already.
            const other = copyToRef.current;
            const behind = other?.innerText === editor.innerText ? null : other;
            handleFormulaInput(draftCtx, behind, editor, { finished });
        });
        loadCellFont(editedCellLook(getContext()), editor.innerText);
    };

    return (
        <div
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            {...restProps}
            onInput={onInput}
            onCompositionEnd={onInput}
            tabIndex={0}
            contentEditable={allowEdit}
        />
    );
};
