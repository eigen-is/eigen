// The command palette's New commands, one for each kind of Eigen document and one for a folder. Each opens the same
// dialog as Drive's New menu, which the app shell mounts for the palette.

import { EIGEN_DOC_ICONS } from '@workspace/lib/eigendoc-icons';
import type { Command } from '@workspace/lib/types/command-palette';
import { EIGEN_DOC_TYPES, newDocumentLabel } from '@workspace/lib/types/drive';
import { FolderPlus } from 'lucide-react';
import { BASE_RANKS } from './base-ranks';

export const createCommands: Command[] = [
    ...EIGEN_DOC_TYPES.map<Command>((type) => ({
        id: `create.${type}`,
        title: newDocumentLabel(type),
        keywords: [`eigen${type}`, 'create'],
        icon: EIGEN_DOC_ICONS[type],
        baseRank: BASE_RANKS.CREATE_EIGENDOC,
        run: (ctx) => ctx.openDriveCreate(type),
    })),
    {
        id: 'create.folder',
        title: 'New folder',
        keywords: ['drive', 'create'],
        icon: FolderPlus,
        baseRank: BASE_RANKS.CREATE_FOLDER,
        run: (ctx) => ctx.openDriveCreate('folder'),
    },
];
