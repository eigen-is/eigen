// A drop target for rows dragged inside Eigen, such as messages dragged onto a mail folder in the sidebar. It reads
// the payload useListDrag writes and hands its ids to onDrop when it accepts their type, and `isOver` lights the
// target up while a drag hovers anywhere on it. Files from the computer go to useFileDropTarget instead.

import { useCallback, useRef, useState } from 'react';
import { EIGEN_DRAG_TYPE } from './use-list-drag';

type UseListDropTargetOptions = {
    acceptTypes: string[];
    onDrop: (data: { type: string; ids: string[] }) => void;
};

export function useListDropTarget({ acceptTypes, onDrop }: UseListDropTargetOptions) {
    const [isOver, setIsOver] = useState(false);
    // A drag moving onto the target's own icon or label leaves the element it was on, so only the last leave counts.
    const dragDepth = useRef(0);

    const getDropProps = useCallback(
        () => ({
            onDragOver: (e: React.DragEvent) => {
                if (e.dataTransfer.types.includes(EIGEN_DRAG_TYPE)) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                }
            },
            onDragEnter: (e: React.DragEvent) => {
                if (e.dataTransfer.types.includes(EIGEN_DRAG_TYPE)) {
                    e.preventDefault();
                    dragDepth.current += 1;
                    setIsOver(true);
                }
            },
            onDragLeave: (e: React.DragEvent) => {
                if (!e.dataTransfer.types.includes(EIGEN_DRAG_TYPE)) return;
                dragDepth.current -= 1;
                if (dragDepth.current <= 0) {
                    dragDepth.current = 0;
                    setIsOver(false);
                }
            },
            onDrop: (e: React.DragEvent) => {
                e.preventDefault();
                dragDepth.current = 0;
                setIsOver(false);
                try {
                    const data = JSON.parse(e.dataTransfer.getData(EIGEN_DRAG_TYPE));
                    if (acceptTypes.includes(data.type)) {
                        onDrop(data);
                    }
                } catch {
                    /* ignore invalid drops */
                }
            },
        }),
        [acceptTypes, onDrop],
    );

    return { isOver, getDropProps };
}
