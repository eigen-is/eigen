// The text of a file Drive's inline editor opens, with the etag it was read at, which the editor's save sends back.
// The editor reads it when its page opens, and a save puts what it wrote back into the same cache.

import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { AppError } from '../../api-error';
import { editorKeys } from './keys';

export function useFileContent(ownerId: string, mountId: string, pathId: string) {
    return useQuery({
        queryKey: editorKeys.content(ownerId, mountId, pathId),
        queryFn: async () => {
            const res = await api.editor({ ownerId })({ mountId })({ pathId }).content.get();
            if (res.error) throw new AppError(res);
            return res.data;
        },
        staleTime: 0,
        enabled: !!ownerId && !!mountId && !!pathId,
    });
}
