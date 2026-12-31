// The quick-look context, through which any surface, such as a file list or an attachment chip, opens a file's preview.
// The preview covers the page while it is open, so it pages and closes itself. The context lives apart from
// PreviewProvider, which renders the preview and so pulls in the whole Drive tree. Code inside that tree, such as the
// file action runner, reads it from here without an import cycle, so this file imports nothing from that tree.

import type { FileSubject } from '@workspace/lib/types/file-subject';
import { createContext, useContext } from 'react';

export type PreviewContextValue = {
    openPreview: (subject: FileSubject, siblings?: FileSubject[]) => void;
};

export const PreviewContext = createContext<PreviewContextValue | undefined>(undefined);

export function usePreview() {
    const context = useContext(PreviewContext);
    if (!context) throw new Error('usePreview must be used within a PreviewProvider');
    return context;
}

export function useOptionalPreview() {
    return useContext(PreviewContext);
}
