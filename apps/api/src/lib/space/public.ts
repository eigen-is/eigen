// The picture of a member or a team, looked up by id. The public avatar route serves it to anyone, a visitor without a
// login included, so it never takes an address. An owner without a picture, or an id nobody has, gets one drawn from the
// id, and anything else gets the generic one.

import * as path from 'node:path';
import { parseOwnerId, parseReference } from '@workspace/lib/types/owner';
import { personSeed } from '@workspace/lib/types/public';
import type { BunFile } from 'bun';
import { getAvatarsDir } from '../config/paths';
import { getTeamExists } from '../team';
import { getUserById, isGuest } from '../user';
import { avatarFileName } from '../user/profile';
import { drawPersonAvatar, drawTeamAvatar } from './wave-avatar';

export async function getAvatarById(id: string): Promise<BunFile | null> {
    switch (parseReference(id)?.kind) {
        case 'team': {
            // Most teams have no avatar, so the file is checked first, and then the team, as a deleted team's avatar
            // must not be served.
            const file = Bun.file(path.join(getAvatarsDir(), avatarFileName(id)));
            if (!(await file.exists())) return null;
            return (await getTeamExists(parseOwnerId(id).id)) ? file : null;
        }
        case 'person': {
            const user = await getUserById(id);
            if (!user || isGuest(user)) return null;
            const file = Bun.file(path.join(getAvatarsDir(), avatarFileName(user.id)));
            return (await file.exists()) ? file : null;
        }
        default:
            return null;
    }
}

// The picture of an owner without a photo, former members included, drawn from their id. Null for anything else, such as
// an empty id or an address.
export async function drawFallbackAvatar(id: string): Promise<Buffer | null> {
    switch (parseReference(id)?.kind) {
        case 'person':
            return drawPersonAvatar(personSeed(id));
        case 'team':
            return drawTeamAvatar(personSeed(id));
        default:
            return null;
    }
}

export const GENERIC_AVATAR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <rect width="256" height="256" fill="#f1f5f9"/>
  <circle cx="128" cy="128" r="96" fill="#94a3b8"/>
</svg>`;
