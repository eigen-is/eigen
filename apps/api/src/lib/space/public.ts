// The picture of a member or a team, looked up by id. The public avatar route serves it to anyone, a visitor without a
// login included, so it never takes an address. An owner without a picture, or an id nobody has, gets a drawn SVG
// whose color comes from the id, and anything else gets the generic one.

import * as path from 'node:path';
import { userColor } from '@workspace/lib/constants/colors';
import { parseOwnerId, parseReference } from '@workspace/lib/types/owner';
import { colorSquareSvg } from '@workspace/lib/types/public';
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
    switch (parseReference(id)?.kind) {
        case 'person':
            return colorSquareSvg(userColor(id));
        // Seven circles that touch each other and the edge of the round picture.
        case 'team':
            return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="-3 -3 6 6">
  <rect x="-3" y="-3" width="6" height="6" fill="#f1f5f9"/>
  <g fill="${userColor(id)}">
    <circle r="1"/>
    <circle cy="-2" r="1"/>
    <circle cy="2" r="1"/>
    <circle cx="1.732" cy="-1" r="1"/>
    <circle cx="1.732" cy="1" r="1"/>
    <circle cx="-1.732" cy="-1" r="1"/>
    <circle cx="-1.732" cy="1" r="1"/>
  </g>
</svg>`;
        default:
            return colorSquareSvg('#94a3b8');
    }
}
