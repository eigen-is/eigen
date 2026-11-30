// The picture of a member or a team, looked up by id. The public avatar route serves it to anyone, a visitor without a
// login included, so it never takes an address. An owner without a picture, or an id nobody has, gets a drawn SVG
// whose color comes from the id, and anything else gets the generic one.

import * as path from 'node:path';
import { parseOwnerId, parseReference } from '@workspace/lib/types/owner';
import type { BunFile } from 'bun';
import { getAvatarsDir } from '../config/paths';
import { getTeamExists } from '../team';
import { getUserById, isGuest } from '../user';
import { avatarFileName } from '../user/profile';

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

export function generateFallbackSvg(id: string): string {
    const kind = parseReference(id)?.kind;
    const seed = kind === 'person' || kind === 'team' ? id : '';
    let hash = 0;
    for (let i = 0; i < seed.length; i++) {
        hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
    }
    const hue = Math.abs(hash) % 360;
    const color = `hsl(${hue}, 45%, 55%)`;

    if (kind === 'team') {
        return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <rect width="256" height="256" fill="#f1f5f9"/>
  <g fill="${color}">
    <circle cx="128" cy="128" r="32"/>
    
    <circle cx="128" cy="64" r="32"/>
    <circle cx="128" cy="192" r="32"/>
    
    <circle cx="183.43" cy="96" r="32"/>
    <circle cx="183.43" cy="160" r="32"/>
    
    <circle cx="72.57" cy="96" r="32"/>
    <circle cx="72.57" cy="160" r="32"/>
  </g>
</svg>`;
    } else {
        return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <rect width="256" height="256" fill="#f1f5f9"/>
  <circle cx="128" cy="128" r="96" fill="${color}"/>
</svg>`;
    }
}
