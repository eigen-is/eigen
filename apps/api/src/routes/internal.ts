// The routes that other containers of the install call, not browsers or apps, such as the mail server checking a
// mail login. They answer only to a caller on a trusted network that did not come through the proxy.

import { MAIL_QUEUE_BACKLOG_TAG } from '@workspace/lib/notification/tags';
import { parseOwnerId } from '@workspace/lib/types/owner';
import { Elysia, t } from 'elysia';
import { requireLocalhost } from '../lib/auth/access';
import { verifyMailLogin } from '../lib/auth/protocol-auth';
import { homeDirUnder } from '../lib/config/paths';
import { refuseShutHome } from '../lib/home';
import { alertOwner } from '../lib/user/alert-owner';

export const internalRouter = new Elysia({ name: 'internal' })
    .post(
        '/internal/auth/verify',
        async ({ body, request, server }): Promise<{ userId?: string; email: string; home: string }> => {
            requireLocalhost(request, server);
            const { ownerId, email } = await verifyMailLogin(body.email, body.password, body.ip);
            // After a yes Dovecot creates the Maildir's missing folders, which would remake a home that a restore or a
            // deletion is moving. The mail server takes this refusal as a temporary failure, so the client retries.
            refuseShutHome(ownerId);
            const { type, id } = parseOwnerId(ownerId);
            return {
                // For a mail container from before team mailboxes, which opens this person's home: so none for a team.
                userId: type === 'user' ? id : undefined,
                email,
                // Relative, because the API and the mail server mount the data folder at different paths.
                home: homeDirUnder('', ownerId),
            };
        },
        {
            body: t.Object({
                email: t.String(),
                password: t.String(),
                // 45 is the longest zone-less IPv6 text form; the slack is room for a zone id.
                ip: t.Optional(t.String({ maxLength: 64 })),
            }),
        },
    )
    // The queue lives on the mail container's private volume, so the API can't count it and is told instead.
    .post(
        '/internal/mail/queue-alert',
        async ({ body, request, server }) => {
            requireLocalhost(request, server);
            return {
                notified: await alertOwner(
                    'Mail queue backlog',
                    `${body.queued} messages queued`,
                    MAIL_QUEUE_BACKLOG_TAG,
                ),
            };
        },
        {
            body: t.Object({
                queued: t.Integer({ minimum: 0 }),
            }),
        },
    );
