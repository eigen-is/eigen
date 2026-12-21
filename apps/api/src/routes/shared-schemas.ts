// The request schemas and schema helpers that more than one route uses, such as an S3 config and toS3Config, which
// makes one whole, a drive import, a document type or a number in a URL path. A schema one route uses lives beside
// that route. They stay in the API, not in the shared lib, so only the backend depends on Elysia's type system.

import { MEMBER_NAME_MAX_LENGTH } from '@workspace/lib/constants/auth';
import { MAX_BULK_IDS } from '@workspace/lib/constants/bulk';
import { S3_NONCURRENT_DAYS_MAX } from '@workspace/lib/constants/s3';
import { ORG_NAME_MAX_LENGTH, SENDER_NAME_MAX_LENGTH } from '@workspace/lib/constants/settings';
import type { EIGEN_DOC_TYPES } from '@workspace/lib/types/drive';
import type { DriveImportSource } from '@workspace/lib/types/drive-convert';
import type { AttachmentReference } from '@workspace/lib/types/drive-reference';
import type { S3Config } from '@workspace/lib/types/mount';
import { keepsSavedSecret } from '@workspace/lib/types/mount';
import { EMAIL_MAX_LENGTH, NAME_MAX_BYTES, NO_CONTROL_PATTERN } from '@workspace/lib/validation';
import type { Static } from 'elysia';
import { t } from 'elysia';
import { ApiError } from '../lib/core';

// An explicit tuple: t.Union(arr.map(t.Literal)) loses the tuple and breaks Elysia's EigenDocType param narrowing.
export const eigenDocTypeSchema = t.Union([
    t.Literal('doc'),
    t.Literal('stickies'),
    t.Literal('slides'),
    t.Literal('sheets'),
    t.Literal('chat'),
    t.Literal('vector'),
]);
// Compile-time guard: fails if EIGEN_DOC_TYPES gains or loses a member without updating the schema above.
type _EigenDocSchemaCoversAll =
    (typeof EIGEN_DOC_TYPES)[number] extends Static<typeof eigenDocTypeSchema> ? true : never;
const _eigenDocSchemaCheck: _EigenDocSchemaCoversAll = true;
void _eigenDocSchemaCheck;

// An enum field as a union of literals. Elysia fills a UnionEnum's default, its first value or an explicit undefined, into
// a body that leaves the field out, so a partial save would overwrite the stored value and an omitted role make an admin.
// Unsafe gives the union of a mapped array its literal type, which TypeBox infers only from a written tuple.
export function enumOf<const T extends readonly [string, ...string[]]>(values: T) {
    return t.Unsafe<T[number]>(t.Union(values.map((value) => t.Literal(value))));
}

// An optional enum field of a partial-update body.
export function optionalEnum<const T extends readonly [string, ...string[]]>(values: T) {
    return t.Optional(enumOf(values));
}

// An id in a body, such as of a path, a mount or an owner. Each names a file, a folder or a row whose name a file system
// caps at 255 bytes.
export const idSchema = t.String({ maxLength: NAME_MAX_BYTES });

// A typed address, or the stored reference of whoever holds it, which is shorter.
export const emailSchema = t.String({ maxLength: EMAIL_MAX_LENGTH });

export const memberNameSchema = t.String({ minLength: 1, maxLength: MEMBER_NAME_MAX_LENGTH });
export const orgNameSchema = t.String({ minLength: 1, maxLength: ORG_NAME_MAX_LENGTH });

// An integer in a URL path, such as an index or a time, which the handler converts. A time before 1970 is negative. It
// stays a string, because Elysia's coercion of a path param throws behind Bun's own router (elysiajs/elysia#2045).
export const integerParam = t.String({ pattern: '^-?\\d+$' });

// The ids a bulk route acts on, in its body: always a list, even of one.
export const bulkIdsSchema = t.Array(idSchema, { minItems: 1, maxItems: MAX_BULK_IDS });

export const attachmentReferenceSchema = t.Object({
    type: t.Literal('reference'),
    ownerId: t.String(),
    mountId: t.String(),
    id: t.String(),
    name: t.String(),
    driveType: t.Union([...eigenDocTypeSchema.anyOf, t.Literal('folder'), t.Literal('file')]),
    mimeType: t.String(),
});

// Whether two types are identical, for the compile-time guards that hold a schema against its shared TS type: a field
// added on one side only fails the check.
export type TypesEqual<X, Y> = (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;
const _attachmentReferenceSchemaMatchesType: TypesEqual<
    Static<typeof attachmentReferenceSchema>,
    AttachmentReference
> = true;
void _attachmentReferenceSchemaMatchesType;

// The Drive file an import-from-drive route reads its bytes from: the picked file's owner, mount and path.
// One definition, so the routes that import from Drive cannot drift apart on the body their hooks post.
export const importFromDriveSchema = t.Object({
    sourceOwnerId: t.String(),
    sourceMountId: t.String(),
    sourcePathId: t.String(),
});
// Compile-time guard: a field added to DriveImportSource without a schema entry above would be stripped
// by Elysia's normalize, so the key sets must match (a structural `extends` check would not catch it).
type _ImportFromDriveSchemaCoversSource =
    Exclude<keyof DriveImportSource, keyof Static<typeof importFromDriveSchema>> extends never ? true : never;
const _importFromDriveSchemaCheck: _ImportFromDriveSchemaCoversSource = true;
void _importFromDriveSchemaCheck;

// Refused as input hygiene, and because a lifecycle rule's <Prefix> can't carry most of them: stripped, the rule
// would cover another prefix.
export const s3PrefixSchema = t.String({
    pattern: NO_CONTROL_PATTERN,
    error: 'The prefix cannot hold a control character',
});

// The secret may be blank: a browser never has a saved one, and toS3Config takes it from the saved config.
export const s3ConfigBody = t.Object({
    endpoint: t.String({ minLength: 1 }),
    bucket: t.String({ minLength: 1 }),
    prefix: t.Optional(s3PrefixSchema),
    accessKeyId: t.String({ minLength: 1 }),
    secretAccessKey: t.String(),
    region: t.Optional(t.String()),
});

export const s3HardenBody = t.Object({
    ...s3ConfigBody.properties,
    noncurrentDays: t.Integer({ minimum: 1, maximum: S3_NONCURRENT_DAYS_MAX }),
});

// The one way an S3 config from a browser becomes whole. `saved` is the config the body edits: a blank secret takes its
// secret where keepsSavedSecret allows it. Any other blank is refused, a saved blank included, or Bun's S3Client would
// sign with the secret in the server's environment.
export function toS3Config(body: Static<typeof s3ConfigBody>, saved: S3Config | undefined): S3Config {
    const config = {
        endpoint: body.endpoint,
        bucket: body.bucket,
        prefix: body.prefix ?? '',
        accessKeyId: body.accessKeyId,
        secretAccessKey: body.secretAccessKey,
        region: body.region,
    };
    if (config.secretAccessKey) return config;
    if (!saved?.secretAccessKey || !keepsSavedSecret(config, saved)) {
        throw new ApiError(400, 'Enter the secret access key for this endpoint, bucket, prefix and access key ID');
    }
    return { ...config, secretAccessKey: saved.secretAccessKey };
}

// The system sender, where empty means the org name and noreply@ the mail domain; handlers check the address.
export const senderNameSchema = t.String({ maxLength: SENDER_NAME_MAX_LENGTH, pattern: NO_CONTROL_PATTERN });
export const senderAddressSchema = t.String({ maxLength: EMAIL_MAX_LENGTH, pattern: '^\\S*$' });
