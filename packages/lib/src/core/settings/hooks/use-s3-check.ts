// The test of an S3 connection and the harden of its bucket, which the Admin app runs on a config as its form holds
// it, such as the default storage or a new team mount. A test of the saved default sends `saved`, so the server fills
// in the secret the browser never had. A refused request comes back as a failed result for the panel to show, here and
// in the other S3 checks, such as a team mount's or the backup bucket's.

import { useMutation } from '@tanstack/react-query';
import { settingsApi } from '@workspace/lib/api';
import type { S3Config } from '@workspace/lib/types/mount';
import type { S3CheckResult, S3HardenResult } from '@workspace/lib/types/settings';
import { AppError, onMutationError } from '../../api-error';

export function useCheckS3Connection() {
    return useMutation({
        mutationFn: async (input: S3Config & { saved?: 'default' }): Promise<S3CheckResult> => {
            const res = await settingsApi.s3check.post(input);
            if (res.error) return checkFailure(res);
            return res.data;
        },
        onError: onMutationError,
    });
}

export function useHardenS3Bucket() {
    return useMutation({
        mutationFn: async (
            input: S3Config & { noncurrentDays: number; saved?: 'default' },
        ): Promise<S3HardenResult> => {
            const res = await settingsApi.s3harden.post(input);
            if (res.error) return hardenFailure(res);
            return res.data;
        },
        onError: onMutationError,
    });
}

// A refused request is a check result like any other: the panel says why.
export function checkFailure(res: ConstructorParameters<typeof AppError>[0]): S3CheckResult {
    return { ok: false, message: new AppError(res).message };
}

// A refused request is a harden result like any other: nothing was applied, and the panel says why.
export function hardenFailure(res: ConstructorParameters<typeof AppError>[0]): S3HardenResult {
    return { ...checkFailure(res), applied: { versioning: false, lifecycle: false }, reason: 'error' };
}
