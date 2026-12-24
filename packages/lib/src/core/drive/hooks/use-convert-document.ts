// Converts an office file in Drive, such as an .xlsx, into a new document beside it. The file action runner calls it for
// a Convert row, and shows what the answer says the file held that did not come over before it opens the document.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { driveApi } from '@workspace/lib/api';
import { EIGEN_DOC_TYPE_INFO } from '@workspace/lib/types/drive';
import type { ConvertTarget } from '@workspace/lib/types/drive-convert';
import { CONVERT_SOURCES } from '@workspace/lib/types/drive-convert';
import { AppError, onMutationError } from '../../api-error';
import { invalidateItemCreated } from './keys';

type ConvertVariables = {
    ownerId: string;
    mountId: string;
    pathId: string;
    parentId: string;
    targetType: ConvertTarget;
};

// The source is per call, not per hook: a file action runs from a menu that only learns which file
// the user picked when the row is clicked.
export function useConvertDocument() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ ownerId, mountId, pathId, targetType }: ConvertVariables) => {
            const response = await driveApi({ ownerId })({ mountId }).file({ pathId }).convert({ targetType }).post({});
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: (_data, variables) =>
            invalidateItemCreated(
                queryClient,
                variables.ownerId,
                variables.mountId,
                variables.parentId,
                EIGEN_DOC_TYPE_INFO[CONVERT_SOURCES[variables.targetType].type].mime,
            ),
        onError: onMutationError,
    });
}
