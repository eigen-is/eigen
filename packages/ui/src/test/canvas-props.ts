// What a host hands CanvasEditor for a drawing that may be edited, with the select tool, nobody to follow and nothing it
// wants to hear. A test spreads it and adds the document, the selection and what it is about.

import { VECTOR_STYLE_DEFAULTS } from '@workspace/lib/vector';
import type { ComponentProps } from 'react';
import type { CanvasEditor } from '../components/vector';
import { NO_FOLLOW } from './awareness-peers';

export const CANVAS_PROPS: Omit<ComponentProps<typeof CanvasEditor>, 'doc' | 'selectedIds' | 'setSelectedIds'> = {
    onCommentHover: () => {},
    viewport: 'infinite',
    styleDefaults: VECTOR_STYLE_DEFAULTS,
    tool: 'select',
    setTool: () => {},
    toolLocked: false,
    setToolLocked: () => {},
    canEdit: true,
    ownerId: 'owner',
    mountId: 'mount',
    fileName: 'Plan',
    toggle: () => {},
    aspectLocked: false,
    croppingId: null,
    setCroppingId: () => {},
    publishCursor: () => {},
    follow: NO_FOLLOW,
    canvasRef: { current: null },
    onTextEditingChange: () => {},
};
