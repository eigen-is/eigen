// Drive's start page has nothing of its own: it sends a signed-in user to the root of their own drive, a guest to
// Shared with me, which holds all a guest can open, and anyone signed out to the login.

import { createFileRoute, redirect } from '@tanstack/react-router';
import { DRIVE_ROOT_ALIAS } from '@workspace/lib/types/drive';
import { DEFAULT_MOUNT_ID } from '@workspace/lib/types/mount';

export const Route = createFileRoute('/')({
    beforeLoad: ({ context }) => {
        const user = context.auth?.user;
        if (!user) {
            throw redirect({ to: '/login' });
        }
        if (user.role === 'guest') {
            throw redirect({ to: '/shared/$to', params: { to: 'with-me' } });
        }
        throw redirect({
            to: '/fs/$ownerId/$mountId/$pathId',
            params: {
                ownerId: user.id,
                mountId: DEFAULT_MOUNT_ID,
                pathId: DRIVE_ROOT_ALIAS,
            },
        });
    },
});
