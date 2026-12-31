// PreviewProvider holds the one quick-look preview an app shows, and renders it while it is open. Anything under it
// opens a file through usePreview, with the siblings the arrow keys page through.

import type { FileSubject } from '@workspace/lib/types/file-subject';
import type React from 'react';
import { useCallback, useState } from 'react';
import { FilePreview } from '../drive/file-preview';
import { PreviewContext, useOptionalPreview, usePreview } from './preview-context';

// The hooks live in the ./preview-context leaf, so code inside the preview's own tree reads them without a cycle.
export { useOptionalPreview, usePreview };

type PreviewState = { subject: FileSubject; siblings: FileSubject[] };

export function PreviewProvider({ children }: { children: React.ReactNode }) {
    const [preview, setPreview] = useState<PreviewState | null>(null);

    const openPreview = useCallback((subject: FileSubject, siblings?: FileSubject[]) => {
        setPreview({ subject, siblings: siblings ?? [] });
    }, []);

    return (
        <PreviewContext.Provider value={{ openPreview }}>
            {children}
            {preview && (
                <FilePreview
                    {...preview}
                    onSubjectChange={(subject) => setPreview({ ...preview, subject })}
                    onClose={() => setPreview(null)}
                />
            )}
        </PreviewContext.Provider>
    );
}
