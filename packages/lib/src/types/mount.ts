// The shared shapes of a drive's mounts, the storage roots of an owner's drive: the storage types, the S3 settings and
// the view of them a browser reads, a mount's saved config and what a mount listing says about it. The API stores and
// checks them, and the settings and admin pages edit them.

export const DEFAULT_MOUNT_ID = 'default';

export const MOUNT_STORAGE_TYPES = ['local', 'local-key', 's3'] as const;
export type MountStorageType = (typeof MOUNT_STORAGE_TYPES)[number];

export type S3Config = {
    endpoint: string;
    bucket: string;
    prefix: string;
    accessKeyId: string;
    secretAccessKey: string;
    region?: string;
};

export const EMPTY_S3: S3Config = { endpoint: '', bucket: '', prefix: '', accessKeyId: '', secretAccessKey: '' };

const S3_REQUIRED = ['endpoint', 'bucket', 'accessKeyId', 'secretAccessKey'] as const;

// The fields a config can't do without that are empty. A blank secret is fine where the server keeps one.
export function missingS3Fields(config: S3Config, secretSaved = false): (keyof S3Config)[] {
    return S3_REQUIRED.filter((key) => !config[key] && !(key === 'secretAccessKey' && secretSaved));
}

export function isS3ConfigValid(config: S3Config, secretSaved = false): boolean {
    return missingS3Fields(config, secretSaved).length === 0;
}

// An S3 config as a route answers it: every field but the secret, which the browser only hears is saved.
export type S3ConfigView = {
    endpoint: string;
    bucket: string;
    prefix: string;
    accessKeyId: string;
    region?: string;
    secretSaved: boolean;
};

// Named field by field, so a field added to S3Config stays on the server until it is named here.
export function s3ConfigView({
    endpoint,
    bucket,
    prefix,
    accessKeyId,
    region,
    secretAccessKey,
}: S3Config): S3ConfigView {
    return { endpoint, bucket, prefix, accessKeyId, region, secretSaved: secretAccessKey !== '' };
}

// A form edits a view as a config whose blank secret asks the server to keep the saved one.
export function toS3Draft({ endpoint, bucket, prefix, accessKeyId, region }: S3ConfigView): S3Config {
    return { endpoint, bucket, prefix, accessKeyId, region, secretAccessKey: '' };
}

// A blank secret keeps the saved one only for the same key, endpoint, bucket and prefix: elsewhere, the server would act
// with that credential on a bucket, host or folder the caller picked. `saved` is the stored config, or its view.
export function keepsSavedSecret(
    next: S3Config,
    saved: Pick<S3Config, 'endpoint' | 'bucket' | 'prefix' | 'accessKeyId'>,
): boolean {
    return (
        next.accessKeyId === saved.accessKeyId &&
        next.endpoint === saved.endpoint &&
        next.bucket === saved.bucket &&
        next.prefix === saved.prefix
    );
}

export type MountConfig = {
    id: string;
    name: string;
    storageType: MountStorageType;
    isDefault: boolean;
    maxSizeMB?: number;
    localPath?: string;
    s3Config?: S3Config;
    createdAt?: Date;
    updatedAt?: Date;
};

// The fields that decide where a mount keeps its bytes, so a new S3Config field belongs here too. An array, so the
// comparison ignores key order.
export function mountStorageIdentity(config: Pick<MountConfig, 'storageType' | 's3Config'>): string {
    const s3 = config.s3Config;
    return JSON.stringify([
        config.storageType,
        s3?.endpoint,
        s3?.bucket,
        s3?.prefix,
        s3?.region,
        s3?.accessKeyId,
        s3?.secretAccessKey,
    ]);
}

export type MountInfo = {
    id: string;
    name: string;
    storageType: MountStorageType;
    isDefault: boolean;
    totalSize: number;
    fileCount: number;
};
