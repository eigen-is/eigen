// The public facts about a member or a team, its name and its picture, looked up by id. The public routes serve them
// to anyone, a visitor without a login included, so they never take or give an address. An owner without a picture,
// or an id nobody has, gets a drawn SVG whose color comes from the id, and anything else gets the generic one.

import * as path from 'node:path';
import { parseOwnerId, parseReference, teamOwnerId } from '@workspace/lib/types/owner';
import type { PublicUser } from '@workspace/lib/types/public';
import type { BunFile } from 'bun';
import { getAvatarsDir } from '../config/paths';
import { getTeam, getTeamExists } from '../team';
import { getUserById, isGuest } from '../user';
import { avatarFileName } from '../user/profile';

// An id that names no member or team is left out, and so is an address.
export async function getBatchPublicInfo(ids: string[]): Promise<Record<string, PublicUser>> {
    const result: Record<string, PublicUser> = {};
    await Promise.all(
        ids.map(async (id) => {
            const info = await getPublicInfo(id);
            if (info) result[id] = info;
        }),
    );
    return result;
}

export async function getAvatarById(id: string): Promise<BunFile | null> {
    switch (parseReference(id)?.kind) {
        case 'team': {
            // The name is built from the parsed id, never the raw input. Most teams have no avatar, so the file is
            // checked before the team, whose deleted avatar must not be served.
            const teamId = parseOwnerId(id).id;
            const file = Bun.file(path.join(getAvatarsDir(), avatarFileName(teamOwnerId(teamId))));
            if (!(await file.exists())) return null;
            return (await getTeamExists(teamId)) ? file : null;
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

async function getPublicInfo(id: string): Promise<PublicUser | null> {
    switch (parseReference(id)?.kind) {
        case 'team': {
            const team = await getTeam(parseOwnerId(id).id);
            return team ? { name: team.name, avatar: `p/avatar/${id}` } : null;
        }
        case 'person': {
            const user = await getUserById(id);
            return user && !isGuest(user) ? { name: user.name, avatar: `p/avatar/${user.id}` } : null;
        }
        default:
            return null;
    }
}
