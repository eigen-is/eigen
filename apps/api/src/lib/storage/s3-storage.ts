// The S3 backend of a mount, and the signed requests Bun's S3Client lacks, such as a copy inside the bucket, a delete
// of many keys at once, the connection check, and the versioning and lifecycle rule that keep an overwritten object
// recoverable. A mount reads, writes, copies and deletes its objects through S3Storage, and callers such as the
// settings routes run the checks.

import { S3_ABORT_INCOMPLETE_UPLOAD_DAYS, S3_LIFECYCLE_RULE_ID } from '@workspace/lib/constants/s3';
import type { S3Config } from '@workspace/lib/types/mount';
import type { S3CheckResult, S3HardenResult, S3LifecycleState, S3VersioningState } from '@workspace/lib/types/settings';
import { escapeXml, stripNonXmlChars } from '@workspace/lib/xml';
import type { S3File } from 'bun';
import { S3Client } from 'bun';
import type { WriteData, XmlElement } from '../core';
import {
    ApiError,
    parseXml,
    storageGone,
    storageUnavailable,
    xmlChild,
    xmlChildren,
    xmlElements,
    xmlText,
} from '../core';
import { errnoOf, storageRequest, UPLOAD_PUT_TIMEOUT_MS, withStorageDeadline } from './deadline';
import type { StorageBackend } from './types';

// `refusePublic` also fails a bucket that answers an unsigned GET of the probe: a backup bucket must be private.
export async function checkS3Connection(
    config: S3Config,
    { refusePublic = false }: { refusePublic?: boolean } = {},
): Promise<S3CheckResult> {
    try {
        const client = new S3Client({
            endpoint: config.endpoint,
            bucket: config.bucket,
            accessKeyId: config.accessKeyId,
            secretAccessKey: config.secretAccessKey,
            region: config.region,
        });
        const testKey = config.prefix ? `${config.prefix}/.eigen-connection-test` : '.eigen-connection-test';
        const testFile = client.file(testKey);
        // Started before the write probe so all three requests overlap: the two bucket-config GETs
        // swallow their own errors into 'unknown', so this never rejects and a failing probe below
        // can throw straight past it.
        const bucketConfig = Promise.all([checkS3Versioning(config), checkS3Lifecycle(config)]);
        await testFile.write('ok');
        const exists = await testFile.exists();
        const readable = refusePublic && exists && (await isPubliclyReadable(config, testKey));
        await testFile.delete();
        if (!exists) throw new Error('Write verification failed');
        if (readable) throw new Error('Anyone can read this bucket without its keys. Make it private first.');
        const [versioning, lifecycle] = await bucketConfig;
        return { ok: true, message: 'Connection successful', versioning, lifecycle };
    } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : 'Connection failed' };
    }
}

// Turns on versioning, then expires noncurrent versions, in that order, because some backends refuse a
// noncurrent-version rule on a bucket that is not versioned yet. Each half is read back when its PUT ran, so the
// caller reports measured state instead of intent. Partial application is an outcome, not a failure.
export async function hardenS3Bucket(config: S3Config, noncurrentDays: number): Promise<S3HardenResult> {
    const applied = { versioning: false, lifecycle: false };
    let reason: S3HardenResult['reason'];
    let versioningNote = '';
    let lifecycleNote = '';

    try {
        const [versioning, lifecycle] = await Promise.all([checkS3Versioning(config), checkS3Lifecycle(config)]);

        if (versioning === 'unknown') {
            // A key that can't read the versioning state can't be trusted to write it blind.
            reason = 'access-denied';
            versioningNote = 'Could not read the versioning state, so it was left alone.';
        } else if (versioning !== 'enabled') {
            const res = await setS3Versioning(config);
            if (res.ok) {
                applied.versioning = true;
                versioningNote = 'Versioning enabled.';
            } else {
                reason = await failureReason(res);
                versioningNote = 'Could not enable versioning.';
            }
        }

        if (lifecycle === 'foreign') {
            reason ??= 'foreign-lifecycle';
            lifecycleNote = 'An existing lifecycle configuration was found, so the cleanup rule was not applied.';
        } else if (lifecycle === 'unknown') {
            reason ??= 'error';
            lifecycleNote = "Could not read the bucket's lifecycle configuration, so the cleanup rule was not applied.";
        } else if (stripNonXmlChars(config.prefix) !== config.prefix) {
            // The rule's <Prefix> would lose the character and cover another prefix's versions.
            reason ??= 'error';
            lifecycleNote =
                "The prefix holds a character a lifecycle rule can't carry, so the cleanup rule was not applied.";
        } else if (lifecycle === 'none' || lifecycle.noncurrentDays !== noncurrentDays) {
            // S3 has no conditional PUT, so a foreign configuration written in the seconds between
            // the read above and this write is replaced. Accepted: the alternative is never writing.
            const res = await setS3LifecycleRule(config, noncurrentDays);
            if (res.ok) {
                applied.lifecycle = true;
                lifecycleNote = `Old versions now expire after ${noncurrentDays} days.`;
            } else {
                reason ??= await failureReason(res);
                lifecycleNote = 'Could not apply the old-version cleanup rule.';
            }
        }

        // Re-read only the half a PUT actually changed; the other half's pre-read is still what the
        // bucket says.
        const [versioningAfter, lifecycleAfter] = await Promise.all([
            applied.versioning ? checkS3Versioning(config) : versioning,
            applied.lifecycle ? checkS3Lifecycle(config) : lifecycle,
        ]);
        return {
            ok: !reason,
            message: [versioningNote, lifecycleNote].filter(Boolean).join(' ') || 'Bucket already had safe settings.',
            versioning: versioningAfter,
            lifecycle: lifecycleAfter,
            applied,
            reason,
        };
    } catch (err) {
        return {
            ok: false,
            message: err instanceof Error ? err.message : 'Bucket update failed',
            applied,
            reason: 'error',
        };
    }
}

// Only a 200 counts: a refusal, a redirect or no answer at all says nothing about anyone reading it.
async function isPubliclyReadable(config: S3Config, key: string): Promise<boolean> {
    try {
        const res = await fetch(`${s3Endpoint(config)}${s3Path(config.bucket, key)}`, {
            redirect: 'manual',
            signal: AbortSignal.timeout(5000),
        });
        await res.body?.cancel();
        return res.status === 200;
    } catch {
        return false;
    }
}

// Path-style, as the S3Client and the signed bucket requests use it; `https://` when no scheme is given.
function s3Endpoint(config: S3Config): string {
    const rawEndpoint = config.endpoint.replace(/\/$/, '');
    return /^https?:\/\//.test(rawEndpoint) ? rawEndpoint : `https://${rawEndpoint}`;
}

// The most keys one DeleteObjects takes.
const S3_DELETE_BATCH = 1000;

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

// SigV4-signed path-style request to the bucket, or to one of its objects when `key` is given. Exported for the
// live-S3 suite, which creates and drops its own throwaway buckets rather than mutating a shared one's configuration.
export async function signedS3Request(
    config: S3Config,
    {
        method,
        key,
        query = '',
        body,
        headers = {},
        signal = AbortSignal.timeout(5000),
    }: {
        method: string;
        key?: string;
        query?: string;
        body?: string;
        headers?: Readonly<Record<string, string>>;
        signal?: AbortSignal;
    },
): Promise<Response> {
    const endpoint = s3Endpoint(config);
    const path = s3Path(config.bucket, key);
    const region = config.region || 'us-east-1';
    const amzDate = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
    const payloadHash = body ? sha256Hex(body) : EMPTY_SHA256;
    // AWS requires Content-MD5 on PUT ?lifecycle; providers that don't need it ignore it.
    const contentMd5 = body ? Bun.CryptoHasher.hash('md5', body, 'base64') : undefined;
    const sent: Record<string, string> = {
        ...headers,
        ...(contentMd5 && { 'content-md5': contentMd5 }),
        'x-amz-content-sha256': payloadHash,
        'x-amz-date': amzDate,
    };
    const signed = Object.entries({ ...sent, host: new URL(endpoint).host }).sort(([a], [b]) => (a < b ? -1 : 1));
    const canonicalHeaders = signed.map(([name, value]) => `${name}:${value}\n`).join('');
    const signedHeaders = signed.map(([name]) => name).join(';');
    const canonicalQuery = query ? `${query}=` : '';
    const canonicalRequest = `${method}\n${path}\n${canonicalQuery}\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
    const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n${sha256Hex(canonicalRequest)}`;
    const kDate = hmac(`AWS4${config.secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, region);
    const kService = hmac(kRegion, 's3');
    const kSigning = hmac(kService, 'aws4_request');
    const signature = hmac(kSigning, stringToSign).toString('hex');
    const authorization =
        `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${credentialScope}, ` +
        `SignedHeaders=${signedHeaders}, Signature=${signature}`;

    return fetch(`${endpoint}${path}${query ? `?${query}` : ''}`, {
        method,
        headers: { ...sent, authorization },
        body,
        signal,
    });
}

// The path of the bucket, or of one object in it, each segment encoded as SigV4 asks: encodeURIComponent also leaves
// !'()* as they are.
function s3Path(bucket: string, key?: string): string {
    const segments = [bucket, ...(key === undefined ? [] : key.split('/'))];
    const encoded = segments.map((segment) =>
        encodeURIComponent(segment).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`),
    );
    return `/${encoded.join('/')}`;
}

// Each child is read in its parent's namespace, so in the root's: whichever the provider answers in (AWS's, none,
// GCS's). Trimmed, for a value that is a word or a number; a prefix keeps its whitespace.
function s3Text(parent: XmlElement | undefined, local: string): string {
    const child = parent && xmlChild(parent, parent.ns, local);
    return child ? xmlText(child).trim() : '';
}

// As S3 decodes it, so it compares with the prefix as written. A rule scopes by its own <Prefix> (the legacy
// form), its <Filter>'s, or the <And> inside its filter.
function rulePrefix(rule: XmlElement): string {
    const filter = xmlChild(rule, rule.ns, 'Filter');
    const and = filter && xmlChild(filter, rule.ns, 'And');
    const prefix =
        xmlChild(rule, rule.ns, 'Prefix') ??
        (filter && xmlChild(filter, rule.ns, 'Prefix')) ??
        (and && xmlChild(and, rule.ns, 'Prefix'));
    return prefix ? xmlText(prefix) : '';
}

async function checkS3Versioning(config: S3Config): Promise<S3VersioningState> {
    try {
        const res = await signedS3Request(config, { method: 'GET', query: 'versioning' });
        if (!res.ok) return 'unknown';
        // Parsed here, not through s3Answer: a blank body is a bucket never versioned, a malformed one unknown.
        const versioning = parseXml(await res.bytes());
        if (!versioning) return 'disabled';
        if (versioning.local !== 'VersioningConfiguration') return 'unknown';
        const status = s3Text(versioning, 'Status');
        if (status === 'Enabled') return 'enabled';
        if (status === 'Suspended') return 'suspended';
        return 'disabled';
    } catch {
        return 'unknown';
    }
}

async function checkS3Lifecycle(config: S3Config): Promise<S3LifecycleState> {
    try {
        const res = await signedS3Request(config, { method: 'GET', query: 'lifecycle' });
        if (res.status === 404) return 'none'; // NoSuchLifecycleConfiguration
        if (!res.ok) return 'unknown';
        // S3 and MinIO answer no configuration with the 404 above. An empty 200 is a store shaped otherwise,
        // whose rules a PUT could replace.
        const lifecycle = await s3Answer(res);
        if (lifecycle?.local !== 'LifecycleConfiguration') return 'unknown';
        const expectedPrefix = config.prefix ? `${config.prefix}/` : '';
        let noncurrentDays: number | null = null;
        for (const rule of xmlElements(lifecycle)) {
            // One rule we didn't author, or any child we can't read as one, makes the whole configuration foreign,
            // because PutBucketLifecycleConfiguration replaces all of it. A configuration that is only ours stays
            // ours even when hand-edited, so harden can repair it.
            if (rule.local !== 'Rule' || rule.ns !== lifecycle.ns || s3Text(rule, 'ID') !== S3_LIFECYCLE_RULE_ID) {
                return 'foreign';
            }
            const days = s3Text(xmlChild(rule, rule.ns, 'NoncurrentVersionExpiration'), 'NoncurrentDays');
            if (
                noncurrentDays === null &&
                /^\d+$/.test(days) &&
                rulePrefix(rule) === expectedPrefix &&
                s3Text(rule, 'Status') === 'Enabled'
            ) {
                noncurrentDays = Number(days);
            }
        }
        // No rules, or ours disabled, missing its expiry, or scoped to another prefix: it cleans up
        // nothing for this config, so report it as no rule and let harden re-PUT it.
        return noncurrentDays === null ? 'none' : { noncurrentDays };
    } catch {
        return 'unknown';
    }
}

// Whether an enabled lifecycle rule over `keyPrefix` aborts incomplete multipart uploads, which clears the parts
// of an upload cut off before Bun could abort it. A configuration that does not read counts as none.
export async function abortsIncompleteUploads(config: S3Config, keyPrefix: string): Promise<boolean> {
    try {
        const res = await signedS3Request(config, { method: 'GET', query: 'lifecycle' });
        if (!res.ok) return false;
        const lifecycle = await s3Answer(res);
        if (lifecycle?.local !== 'LifecycleConfiguration') return false;
        return xmlChildren(lifecycle, lifecycle.ns, 'Rule').some(
            (rule) =>
                xmlChild(rule, rule.ns, 'AbortIncompleteMultipartUpload') &&
                s3Text(rule, 'Status') === 'Enabled' &&
                keyPrefix.startsWith(rulePrefix(rule)),
        );
    } catch {
        return false;
    }
}

function setS3Versioning(config: S3Config): Promise<Response> {
    return signedS3Request(config, {
        method: 'PUT',
        query: 'versioning',
        body: '<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>',
    });
}

function setS3LifecycleRule(config: S3Config, noncurrentDays: number): Promise<Response> {
    // Prefix-scoped when the mount has one, so Eigen never expires another tenant's versions.
    const prefix = config.prefix ? `<Prefix>${escapeXml(config.prefix)}/</Prefix>` : '';
    const body =
        `<LifecycleConfiguration><Rule><ID>${S3_LIFECYCLE_RULE_ID}</ID>` +
        `<Filter>${prefix}</Filter><Status>Enabled</Status>` +
        `<NoncurrentVersionExpiration><NoncurrentDays>${noncurrentDays}</NoncurrentDays></NoncurrentVersionExpiration>` +
        '<AbortIncompleteMultipartUpload>' +
        `<DaysAfterInitiation>${S3_ABORT_INCOMPLETE_UPLOAD_DAYS}</DaysAfterInitiation>` +
        '</AbortIncompleteMultipartUpload></Rule></LifecycleConfiguration>';
    return signedS3Request(config, { method: 'PUT', query: 'lifecycle', body });
}

// A body that doesn't read as an S3 error has no code, and the status alone decides.
async function failureReason(res: Response): Promise<'access-denied' | 'not-supported' | 'error'> {
    const code = s3ErrorCode(await s3Answer(res));
    if (res.status === 403 || code === 'AccessDenied') return 'access-denied';
    if (res.status === 501 || code === 'NotImplemented') return 'not-supported';
    return 'error';
}

// The root of an answer's XML body, or null when it has none or it doesn't parse. A long copy keeps its connection
// open with whitespace before the body, which may not come before an XML declaration.
async function s3Answer(res: Response): Promise<XmlElement | null> {
    return res
        .text()
        .then((text) => parseXml(text.trimStart()))
        .catch(() => null);
}

function s3ErrorCode(answer: XmlElement | null): string {
    return answer?.local === 'Error' ? s3Text(answer, 'Code') : '';
}

// The code goes on the error, where the retry reads it.
function s3Failure(message: string, code: string): Error {
    return Object.assign(new Error(`${message} ${code}`), { code });
}

function sha256Hex(data: string): string {
    return Bun.CryptoHasher.hash('sha256', data, 'hex');
}

function hmac(key: string | Buffer, data: string): Buffer {
    return new Bun.CryptoHasher('sha256', key).update(data).digest();
}

export class S3Storage implements StorageBackend {
    private readonly client: S3Client;
    private readonly config: S3Config;

    public constructor(config: S3Config) {
        this.client = new S3Client({
            endpoint: config.endpoint,
            bucket: config.bucket,
            accessKeyId: config.accessKeyId,
            secretAccessKey: config.secretAccessKey,
            region: config.region,
        });
        this.config = config;
    }

    public getKey(key: string): string {
        // S3 keys are not filesystem paths, so resolveWithinBase doesn't apply; this segment check is the S3 guard.
        const segments = key.split('/');
        if (segments.some((seg) => seg === '..')) {
            throw new ApiError(400, 'Invalid storage path: path traversal detected');
        }
        // An empty segment, from a leading, trailing or double slash, builds `prefix//x`, which S3 refuses.
        if (segments.some((seg) => seg === '')) {
            throw new ApiError(400, 'Invalid storage path: empty path segment');
        }
        return this.config.prefix ? `${this.config.prefix}/${key}` : key;
    }

    public read(key: string): S3File {
        return this.client.file(this.getKey(key));
    }

    public write(key: string, data: WriteData): Promise<number> {
        return this.read(key).write(data);
    }

    // CopyObject, so the bytes stay in the bucket. It can answer 200 and still fail, with an Error body, so only a
    // CopyObjectResult counts.
    public copy(fromKey: string, toKey: string): Promise<void> {
        const copyOnce = async (signal: AbortSignal): Promise<void> => {
            let res: Response;
            let answer: XmlElement | null;
            try {
                res = await signedS3Request(this.config, {
                    method: 'PUT',
                    key: this.getKey(toKey),
                    headers: { 'x-amz-copy-source': s3Path(this.config.bucket, this.getKey(fromKey)) },
                    signal,
                });
                answer = await s3Answer(res);
            } catch (error) {
                throw storageUnavailable(error);
            }
            if (res.ok && answer?.local === 'CopyObjectResult') return;
            const code = s3ErrorCode(answer);
            const cause = s3Failure(`S3 copy of ${fromKey} to ${toKey} answered ${res.status}`, code);
            throw code === 'NoSuchKey' ? storageGone(cause) : storageUnavailable(cause);
        };
        return storageRequest('copy', fromKey, copyOnce, UPLOAD_PUT_TIMEOUT_MS);
    }

    public async delete(key: string): Promise<boolean> {
        try {
            await withStorageDeadline(() => this.read(key).delete());
            return true;
        } catch (error) {
            if (errnoOf(error) === 'NoSuchBucket') return true;
            console.error(`Failed to delete S3 file ${key}:`, error);
            return false;
        }
    }

    // DeleteObjects, a thousand keys a request, one after another until `signal` stops them; the first is always sent,
    // so a delete started before the abort removes its object. AWS and MinIO refuse one without the Content-MD5 that
    // signedS3Request sends with every body.
    public async deleteMany(keys: readonly string[], signal: AbortSignal): Promise<string[]> {
        const kept: string[] = [];
        for (let start = 0; start < keys.length; start += S3_DELETE_BATCH) {
            const batch = keys.slice(start, start + S3_DELETE_BATCH);
            kept.push(...(start > 0 && signal.aborted ? batch : await this.deleteBatch(batch)));
        }
        return kept;
    }

    // A 200 still names each key it could not delete in an Error, as the key went over the wire, and Quiet leaves the
    // deleted ones out. A missing bucket is everything gone, as for delete(); a throttle or a 5xx is sent again.
    private async deleteBatch(keys: readonly string[]): Promise<string[]> {
        try {
            const sent = new Map(keys.map((key) => [stripNonXmlChars(this.getKey(key)), key]));
            const objects = [...sent.keys()].map((key) => `<Object><Key>${escapeXml(key)}</Key></Object>`);
            const body = `<Delete><Quiet>true</Quiet>${objects.join('')}</Delete>`;
            const deleteOnce = async (signal: AbortSignal): Promise<XmlElement[]> => {
                let res: Response;
                let answer: XmlElement | null;
                try {
                    res = await signedS3Request(this.config, { method: 'POST', query: 'delete', body, signal });
                    answer = await s3Answer(res);
                } catch (error) {
                    throw storageUnavailable(error);
                }
                if (res.ok && answer?.local === 'DeleteResult') return xmlChildren(answer, answer.ns, 'Error');
                const code = s3ErrorCode(answer);
                if (code === 'NoSuchBucket') return [];
                throw storageUnavailable(s3Failure(`S3 delete of ${keys.length} keys answered ${res.status}`, code));
            };
            const errors = await storageRequest('delete', `${keys.length} keys`, deleteOnce);
            if (errors.length > 0) {
                console.error(
                    `S3 kept ${errors.length} of ${keys.length} files, the first with ${s3Text(errors[0], 'Code')}`,
                );
            }
            return errors.flatMap((error) => {
                const objectKey = xmlChild(error, error.ns, 'Key');
                // Untrimmed, as the key was sent.
                const wireKey = objectKey ? xmlText(objectKey) : '';
                const key = sent.get(wireKey);
                if (key !== undefined) return [key];
                console.error(`S3 kept "${wireKey}", which names no key of the request`);
                return [];
            });
        } catch (error) {
            console.error(`Failed to delete ${keys.length} S3 files:`, error);
            return [...keys];
        }
    }

    public async exists(key: string): Promise<boolean> {
        // A missing object resolves false; a throw is the provider failing. 503 is the shape the
        // create (rollback) and open (1013 close) paths speak, so the outage reads as one and not as a 500.
        try {
            return await storageRequest('exists', key, () => this.read(key).exists());
        } catch (error) {
            console.error(`S3 exists probe failed for ${key}:`, error);
            throw storageUnavailable(error);
        }
    }

    // Every key under the prefix, relative to it.
    public async list(): Promise<string[]> {
        const base = this.config.prefix ? `${this.config.prefix}/` : '';
        const keys: string[] = [];
        let continuationToken: string | undefined;
        do {
            const page = await storageRequest('list', base, () =>
                this.client.list({ prefix: base, continuationToken }),
            );
            for (const { key } of page.contents ?? []) keys.push(key.slice(base.length));
            continuationToken = page.isTruncated ? page.nextContinuationToken : undefined;
        } while (continuationToken);
        return keys;
    }

    public async size(key: string): Promise<number | null> {
        // A missing object is null, like LocalStorage; any other failure is the provider failing, as in exists().
        try {
            return (await storageRequest('size', key, () => this.read(key).stat())).size;
        } catch (error) {
            if (errnoOf(error) === 'NoSuchKey') return null;
            throw storageUnavailable(error);
        }
    }
}
