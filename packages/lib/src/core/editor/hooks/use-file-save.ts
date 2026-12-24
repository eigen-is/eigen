// The mutation that saves a text file from Drive's inline editor. It sends the content and the etag the
// editor holds, and returns the server's answer: the new etag, or a conflict. A save that landed puts what
// it sent and its new etag into the editor's cache, so the next Edit opens it without reading the file
// again, and refreshes the file's row.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { FileEditorContent } from '@workspace/lib/types/file-kinds';
import { api } from '../../api';
import { AppError, onMutationError } from '../../api-error';
import { invalidatePath } from '../../drive/hooks/keys';
import { editorKeys } from './keys';

type SaveParams = {
    content: string;
    expectedEtag: string;
    force?: boolean;
};

export function useFileSave(ownerId: string, mountId: string, pathId: string) {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async (params: SaveParams) => {
            const res = await api.editor({ ownerId })({ mountId })({ pathId }).content.put(params);
            if (res.error) throw new AppError(res);
            return res.data;
        },
        onSuccess: async (data, { content }) => {
            if (data.conflict) return;
            const queryKey = editorKeys.content(ownerId, mountId, pathId);
            // A read under way, such as a window focus's, would land over the save with the old text and etag.
            await queryClient.cancelQueries({ queryKey });
            queryClient.setQueryData<FileEditorContent>(queryKey, { content, etag: data.etag });
            invalidatePath(queryClient, ownerId, mountId, pathId);
        },
        onError: onMutationError,
    });
}
