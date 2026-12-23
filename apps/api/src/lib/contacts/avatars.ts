// Contact photos for the Contacts part of a Home. An upload is resized to a WebP and kept in the avatars folder, a
// photo inside a vCard is cached there too, and a sweep removes images that nothing uses any more. The contacts
// routes call it to store and serve these images. The avatars folder is a second source of truth beside the
// cards, not a cache.

import { PATHS } from '../config/paths';
import { ApiError, isEnoent } from '../core';
import { generateImagePreview } from '../shared/thumbnails';
import type { ParsedCardPhoto } from '../vcard/types';
import type { EmbedFormat } from './card-store';
import {
    AVATAR_FILENAME,
    avatarCacheName,
    avatarNameOf,
    avatarUrl,
    stagedEmbedCandidates,
    stagedEmbedName,
} from './card-store';
import type { Contacts } from './contacts';
import * as schema from './schema';

// No card uses a staged upload yet, so the sweep leaves it alone while the user fills in the form.
const AVATAR_STAGE_GRACE_MS = 60 * 60 * 1000;

const AVATAR_PREVIEW = { maxSize: 512, quality: 80, fit: 'cover' } as const;

// Every device sync of a card carries its embedded GIF, so past this size the embed is a JPEG of the first frame.
const AVATAR_EMBED_GIF_MAX_BYTES = 2 * 1024 * 1024;

// The embed is what a save writes verbatim into PHOTO; the webp sibling is what it promotes to the cache.
export type StagedAvatarPair = { embed: { bytes: Uint8Array; mediaType: string }; webp: Uint8Array };

// Both images come from the upload itself, never from one another, so neither is compressed twice.
export async function uploadAvatar(contacts: Contacts, file: File): Promise<string> {
    contacts.sweepAvatars();

    const buffer = Buffer.from(await file.arrayBuffer());
    const encode = async (format: EmbedFormat | 'webp') => {
        const options = { ...AVATAR_PREVIEW, format };
        const image = await generateImagePreview(buffer, file.type, file.name, '', 'avatar', options);
        if (!image) throw new ApiError(400, 'Failed to generate avatar thumbnail');
        return image;
    };
    const webp = await encode('webp');

    // Animation wins over alpha because a GIF always reports hasAlpha.
    let format: EmbedFormat = webp.frameCount > 1 ? 'gif' : webp.hasAlpha ? 'png' : 'jpeg';
    let embed = await encode(format);
    if (format === 'gif' && embed.data.byteLength > AVATAR_EMBED_GIF_MAX_BYTES) {
        format = 'jpeg';
        embed = await encode(format);
    }

    const webpName = `${crypto.randomUUID()}.webp`;
    const embedName = stagedEmbedName(webpName, format);
    // Under the lock, so the sweep's recount can't land between a write and its byte count.
    await contacts.writeLock.run(async () => {
        await contacts.storage.write(`${PATHS.CONTACTS.AVATARS}/${webpName}`, webp.data);
        await contacts.storage.write(`${PATHS.CONTACTS.AVATARS}/${embedName}`, embed.data);
        contacts.avatarsBytes += webp.data.byteLength + embed.data.byteLength;
    });

    return avatarUrl(contacts.home.user.id, webpName);
}

export async function downloadAvatar(contacts: Contacts, filename: string): Promise<ArrayBuffer | null> {
    if (!AVATAR_FILENAME.test(filename)) {
        return null;
    }
    try {
        return await contacts.storage.file(`${PATHS.CONTACTS.AVATARS}/${filename}`).arrayBuffer();
    } catch (error) {
        // Null means no photo, so a file the disk can't read is an error.
        if (isEnoent(error)) return null;
        throw error;
    }
}

// A staged file that is gone is an error, so the user uploads it again instead of losing the photo they chose.
export async function resolveStagedAvatar(
    contacts: Contacts,
    stagedUrl: string | undefined,
): Promise<StagedAvatarPair | null> {
    if (!stagedUrl) return null;
    const webpName = avatarNameOf(stagedUrl);
    const webp = await downloadAvatar(contacts, webpName);
    if (webp) {
        for (const { name, mediaType } of stagedEmbedCandidates(webpName)) {
            const path = `${PATHS.CONTACTS.AVATARS}/${name}`;
            if (!(await contacts.storage.exists(path))) continue;
            const bytes = new Uint8Array(await contacts.storage.file(path).arrayBuffer());
            return { embed: { bytes, mediaType }, webp: new Uint8Array(webp) };
        }
    }
    throw new ApiError(400, 'Avatar upload could not be found — please upload it again');
}

// The name hashes the embedded bytes, as deriveCardPhotoCache does from the card's PHOTO, so both agree on one file.
export async function promoteAvatarCache(
    contacts: Contacts,
    contactId: string,
    staged: StagedAvatarPair,
): Promise<string> {
    const name = avatarCacheName(contactId, staged.embed.bytes);
    const path = `${PATHS.CONTACTS.AVATARS}/${name}`;
    const replaced = (await contacts.storage.size(path)) ?? 0;
    await contacts.storage.write(path, staged.webp);
    contacts.avatarsBytes += staged.webp.byteLength - replaced;
    return avatarUrl(contacts.home.user.id, name);
}

// Makes the picture only when it is missing: a phone sends the whole card for a name edit, and the first one is the
// best copy. A photo that is a URL is never fetched, since the card could name any address.
export async function deriveCardPhotoCache(
    contacts: Contacts,
    id: string,
    photo: ParsedCardPhoto | null,
): Promise<string> {
    if (photo?.kind !== 'inline') return '';
    const name = avatarCacheName(id, photo.bytes);
    const path = `${PATHS.CONTACTS.AVATARS}/${name}`;
    if (!(await contacts.storage.exists(path))) {
        const mediaType = photo.mediaType ?? 'image/jpeg';
        const bytes = Buffer.from(photo.bytes);
        const image = await generateImagePreview(bytes, mediaType, 'avatar', '', 'avatar', AVATAR_PREVIEW);
        if (!image) return '';
        await contacts.storage.write(path, image.data);
        contacts.avatarsBytes += image.data.byteLength;
    }
    return avatarUrl(contacts.home.user.id, name);
}

// Under the write lock, as every change to avatarsBytes is, so the recount at its end overwrites none. A running sweep
// checks the signal after each read, so it stops before it reads the closed index.
export function cleanupAvatarImages(contacts: Contacts, signal: AbortSignal): Promise<void> {
    return contacts.writeLock.run(async () => {
        await contacts.storage.mkdir(PATHS.CONTACTS.AVATARS);
        const files = await contacts.storage.list(PATHS.CONTACTS.AVATARS);
        signal.throwIfAborted();

        // Straight from the index: the public list hides group rows, whose photo caches are referenced too.
        const referenced = new Set(
            contacts.db
                .select({ data: schema.contacts.data })
                .from(schema.contacts)
                .all()
                .map((row) => row.data?.avatar)
                .filter((url): url is string => !!url)
                .map(avatarNameOf),
        );

        const now = Date.now();
        for (const file of files) {
            if (referenced.has(file)) continue;
            const stat = await contacts.storage.stat(`${PATHS.CONTACTS.AVATARS}/${file}`);
            signal.throwIfAborted();
            if (now - stat.mtimeMs < AVATAR_STAGE_GRACE_MS) continue;
            await contacts.storage.delete(`${PATHS.CONTACTS.AVATARS}/${file}`);
        }

        contacts.avatarsBytes = await contacts.storage.dirSize(PATHS.CONTACTS.AVATARS);
    }, signal);
}
