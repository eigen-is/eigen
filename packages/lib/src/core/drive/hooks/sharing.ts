// The hooks behind sharing a Drive item: changing its ACL, mailing its collaborators, asking for access, and
// reading who may open it, such as the viewer's own permissions, its effective members and the shared lists.
// Sharing UI such as the Share dialog calls them; checkPathAccess is the mail composer's one-off probe at send.

import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { driveApi } from '@workspace/lib/api';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { DrivePath, DrivePathRef } from '@workspace/lib/types/drive';
import type {
    DriveACLDelta,
    DriveAccessCheckResult,
    DrivePathPermissions,
    DriveVisibility,
} from '@workspace/lib/types/drive-access';
import { SSEventType } from '@workspace/lib/types/sse';
import { isPersonRefusal } from '@workspace/lib/validation';
import { toast } from 'sonner';
import { AppError, onMutationError } from '../../api-error';
import { driveKeys, invalidateDriveChanged, invalidatePath } from './keys';

// The path names its own owner and mount, so one instance shares an item from any drive. An added id is a reference or
// a typed address, and a removed one is the reference the path stores.
export function useUpdateACL(viewerId: string) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({
            path,
            add,
            remove,
            visibility,
            sharingRestricted,
        }: {
            path: DrivePath;
            add?: DriveACLDelta['add'];
            remove?: DriveACLDelta['remove'];
            visibility?: DriveVisibility;
            sharingRestricted?: boolean;
        }) => {
            const response = await driveApi({ ownerId: path.ownerId })({ mountId: path.mountId })
                .path({ pathId: path.id })
                .acl.put({ add, remove, visibility, sharingRestricted });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: (_data, { path }) => {
            invalidatePath(queryClient, path.ownerId, path.mountId, path.id);
            invalidateDriveChanged(queryClient, viewerId, [{ type: SSEventType.DRIVE_ACL_UPDATED, path }]);
            toast.success('Sharing updated');
        },
        // The Share dialog shows a person the server refuses under its people field, so a toast would say it twice.
        onError: (error) => {
            if (isRefusedPerson(error)) return;
            onMutationError(error);
        },
    });
}

// A 400 that names a person the server won't take, such as an address no account holds yet.
export function isRefusedPerson(error: unknown): error is AppError {
    return error instanceof AppError && error.status === 400 && isPersonRefusal(error.message);
}

export function useEmailCollaborators(ownerId: string, mountId: string) {
    return useMutation({
        mutationFn: async ({
            pathId,
            subject,
            message,
            sendCopyToSelf,
        }: {
            pathId: string;
            subject: string;
            message: string;
            sendCopyToSelf: boolean;
        }) => {
            const response = await driveApi({ ownerId })({ mountId }).path({ pathId })['email-collaborators'].post({
                subject,
                message,
                sendCopyToSelf,
            });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: ({ failedRecipients }) => {
            if (failedRecipients.length) toast.error(`Delivery to ${failedRecipients.join(', ')} failed`);
            else toast.success('Email sent');
        },
        onError: onMutationError,
    });
}

export function useCheckPermissions(ownerId: string, mountId: string, pathId: string | undefined) {
    return useQuery({
        queryKey: driveKeys.permissions(ownerId, mountId, pathId || ''),
        queryFn: pathId ? () => fetchPathPermissions({ ownerId, mountId, pathId }) : skipToken,
        staleTime: STALE_TIME.FIVE_MINUTES,
    });
}

// A plain function too, for a route's beforeLoad, whose context holds no query client.
export async function fetchPathPermissions({ ownerId, mountId, pathId }: DrivePathRef): Promise<DrivePathPermissions> {
    const response = await driveApi({ ownerId })({ mountId }).path({ pathId }).permissions.get();
    if (response.error) throw new AppError(response);
    return response.data;
}

// Teams expanded into their members and the folders above walked, each person once.
export function useEffectiveMembers(ownerId: string, mountId: string, pathId: string | undefined) {
    return useQuery({
        queryKey: driveKeys.effectiveMembers(ownerId, mountId, pathId || ''),
        queryFn: pathId
            ? async () => {
                  const response = await driveApi({ ownerId })({ mountId }).path({ pathId })['effective-members'].get();
                  if (response.error) throw new AppError(response);
                  return response.data;
              }
            : skipToken,
        staleTime: STALE_TIME.FIVE_MINUTES,
    });
}

export function useSharedPaths(ownerId: string, to: 'by-me' | 'with-me') {
    return useQuery({
        queryKey: driveKeys.shared(ownerId, to),
        queryFn: ownerId
            ? async () => {
                  const response =
                      to === 'by-me'
                          ? await driveApi({ ownerId }).shared['by-me'].get()
                          : await driveApi({ ownerId }).shared['with-me'].get();
                  if (response.error) throw new AppError(response);
                  return response.data;
              }
            : skipToken,
        staleTime: STALE_TIME.FIVE_MINUTES,
    });
}

export function useRequestAccess(ownerId: string, mountId: string, pathId: string) {
    return useMutation({
        mutationFn: async (body: { message?: string }) => {
            const response = await driveApi({ ownerId })({ mountId }).path({ pathId })['request-access'].post(body);
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onError: onMutationError,
    });
}

// Not a query hook: the answer holds only at the moment of send, so it is never cached.
export async function checkPathAccess(
    ownerId: string,
    mountId: string,
    pathId: string,
    emails: string[],
): Promise<DriveAccessCheckResult> {
    const response = await driveApi({ ownerId })({ mountId }).path({ pathId })['access-check'].post({ emails });
    if (response.error) throw new AppError(response);
    return response.data;
}
