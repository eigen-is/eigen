// The routes of the first setup, which the Admin app's setup wizard calls before any account exists: whether setup is
// pending, a test and harden of the bucket the wizard picks, and the setup itself. Every one but the status needs the
// setup token that the setup link carries, and the harden and the setup go into the security log as the setup's.

import { ORG_NAME_MAX } from '@workspace/lib/constants/settings';
import { referenceOf } from '@workspace/lib/types/owner';
import type { S3CheckResult, S3HardenResult, SetupResult, SetupStatus } from '@workspace/lib/types/settings';
import { SERVER_STORAGE_TYPES } from '@workspace/lib/types/settings';
import { MEMBER_NAME_MAX, MIN_PASSWORD_LENGTH } from '@workspace/lib/validation';
import { Elysia, t } from 'elysia';
import { logAdmin } from '../lib/security-log/security-log';
import { completeSetup, getSetupStatus } from '../lib/setup/setup';
import { requireSetupToken } from '../lib/setup/setup-token';
import { checkS3Connection, hardenS3Bucket } from '../lib/storage/s3-storage';
import {
    enumOf,
    s3ConfigBody,
    s3HardenBody,
    senderAddressSchema,
    senderNameSchema,
    toS3Config,
} from './shared-schemas';

// setupToken is optional in the schemas, so a missing one gets requireSetupToken's answer, not a validation error.
export const setupRouter = new Elysia({ name: 'setup' })
    .get('/setup/status', (): SetupStatus => getSetupStatus())
    .post(
        '/setup/s3check',
        async ({ body }): Promise<S3CheckResult> => {
            requireSetupToken(body.setupToken);
            return checkS3Connection(toS3Config(body, undefined));
        },
        { body: t.Object({ ...s3ConfigBody.properties, setupToken: t.Optional(t.String()) }) },
    )
    .post(
        '/setup/s3harden',
        async ({ body }): Promise<S3HardenResult> => {
            requireSetupToken(body.setupToken);
            const s3Config = toS3Config(body, undefined);
            const result = await hardenS3Bucket(s3Config, body.noncurrentDays);
            if (result.applied.versioning || result.applied.lifecycle) {
                const { bucket, endpoint } = s3Config;
                logAdmin('setup', { action: 'storage.s3-hardened', bucket, endpoint });
            }
            return result;
        },
        { body: t.Object({ ...s3HardenBody.properties, setupToken: t.Optional(t.String()) }) },
    )
    .post(
        '/setup/complete',
        async ({ body: { setupToken, s3Config, ...input } }): Promise<SetupResult> => {
            requireSetupToken(setupToken);
            const result = await completeSetup({ ...input, s3Config: s3Config && toS3Config(s3Config, undefined) });
            // The first account is the owner, a member, never a guest.
            const target = referenceOf({ ...result.user, isGuest: false });
            logAdmin('setup', { action: 'server.setup-completed', target });
            return result;
        },
        {
            body: t.Object({
                setupToken: t.Optional(t.String()),
                orgName: t.String({ minLength: 1, maxLength: ORG_NAME_MAX }),
                storageType: enumOf(SERVER_STORAGE_TYPES),
                s3Config: t.Optional(s3ConfigBody),
                adminUsername: t.String({ minLength: 1 }),
                adminPassword: t.String({ minLength: MIN_PASSWORD_LENGTH }),
                adminName: t.String({ minLength: 1, maxLength: MEMBER_NAME_MAX }),
                senderName: t.Optional(senderNameSchema),
                senderAddress: t.Optional(senderAddressSchema),
            }),
        },
    );
