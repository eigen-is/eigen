// Drive's page of a text file, such as a .txt, a .md or source code: the server's rendered preview under the file's
// crumbs, and an Edit button that swaps in the code editor on the file's raw text. The crumbs are the folder list's
// own, read from the file's chain, so a file opened from Shared with me, a team drive or search reads the path its
// folder would. The edit route mounts it for any file Drive edits in place.

import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { TEXT_PREVIEW_MAX_BYTES } from '@workspace/lib/constants/preview';
import { useBreadcrumb, useCheckPermissions, useTextPreview } from '@workspace/lib/drive';
import { invalidateEditorContent, useFileContent } from '@workspace/lib/editor';
import type { DrivePath } from '@workspace/lib/types/drive';
import { Button } from '@workspace/ui/components/button';
import { useMountLabel } from '@workspace/ui/components/drive';
import { DriveBreadcrumb } from '@workspace/ui/components/drive/drive-breadcrumb';
import { Column, ColumnLayout, ErrorState, LoadingState } from '@workspace/ui/components/layout/app';
import { Toolbar } from '@workspace/ui/components/layout/toolbar';
import { lazy, Suspense, useState } from 'react';

const CodeEditor = lazy(() => import('./code-editor').then((m) => ({ default: m.CodeEditor })));

type TextFilePageProps = {
    path: DrivePath;
    onClose: () => void;
};

export function TextFilePage({ path, onClose }: TextFilePageProps) {
    const [editing, setEditing] = useState(false);
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const { data, isLoading, error } = useFileContent(path.ownerId, path.mountId, path.id);
    const { data: permissions } = useCheckPermissions(path.ownerId, path.mountId, path.id);
    // The file's own chain, not its folder's: a file shared on its own has a folder the viewer can't read.
    const { data: breadcrumbPaths = [] } = useBreadcrumb(path.ownerId, path.mountId, path.id);
    const mountLabel = useMountLabel(path.ownerId, path.mountId);
    const { data: preview, isError: previewFailed } = useTextPreview(
        path.ownerId,
        path.mountId,
        path.id,
        path.updatedAt,
        !editing,
    );

    if (isLoading && !preview) {
        return <LoadingState />;
    }

    // A later read that fails keeps the open file, as its editor may hold unsaved text.
    if (!data && (error || !preview)) {
        return <ErrorState detail={error?.message || 'Failed to load file'} />;
    }

    if (editing) {
        if (!data) return <LoadingState />;
        return (
            <Suspense fallback={<LoadingState />}>
                <CodeEditor
                    content={data.content}
                    etag={data.etag}
                    path={path}
                    onBack={onClose}
                    onDone={() => setEditing(false)}
                    onReload={() => {
                        invalidateEditorContent(queryClient, path.ownerId, path.mountId, path.id);
                        setEditing(false);
                    }}
                />
            </Suspense>
        );
    }

    const toolbar = (
        <Toolbar>
            <DriveBreadcrumb
                paths={breadcrumbPaths}
                mountLabel={mountLabel}
                onNavigate={(folder) =>
                    navigate({
                        to: '/fs/$ownerId/$mountId/$pathId',
                        params: { ownerId: folder.ownerId, mountId: folder.mountId, pathId: folder.id },
                    })
                }
                onOpenSharedWithMe={() => navigate({ to: '/shared/$to', params: { to: 'with-me' } })}
                itemClassName="text-base"
            />
            {permissions?.canWrite && data && (
                <Button size="sm" onClick={() => setEditing(true)}>
                    Edit
                </Button>
            )}
        </Toolbar>
    );

    return (
        <ColumnLayout>
            <Column id="list" width="flex" onBack={onClose} toolbar={toolbar}>
                <div className="h-full overflow-auto app-gutter">
                    <div className="app-reading mx-auto">
                        {preview?.body ? (
                            <div
                                className="eigen-prose [&_pre]:whitespace-pre-wrap [&_pre]:break-words"
                                dangerouslySetInnerHTML={{ __html: preview.body }}
                            />
                        ) : previewFailed ? (
                            <ErrorState
                                message={
                                    path.size > TEXT_PREVIEW_MAX_BYTES
                                        ? 'This file is too large to preview.'
                                        : undefined
                                }
                            />
                        ) : (
                            <LoadingState />
                        )}
                    </div>
                </div>
            </Column>
        </ColumnLayout>
    );
}
