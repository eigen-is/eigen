// The address a mailbox had before the URL named its account. Every link of then, such as a bookmark or a
// notification's, meant the user's own mailbox, so it goes on there with its search.

import { createFileRoute, redirect } from '@tanstack/react-router';

export const Route = createFileRoute('/_auth/box/$mailbox')({
    beforeLoad: ({ context, params }) => {
        throw redirect({
            to: '/$ownerId/$mailbox',
            params: { ownerId: context.user.id, mailbox: params.mailbox },
            search: true,
            replace: true,
        });
    },
});
