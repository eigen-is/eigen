// The route that searches a user's mail and files in one request. The caller can limit it to one source, and the
// results come back as one list of messages and one of files. It is for the user's own Home, or for the mail alone of
// a team they are in, and not for guests.

import type { DrivePath } from '@workspace/lib/types/drive';
import { parseOwnerId } from '@workspace/lib/types/owner';
import type { SearchResponse, SearchSource } from '@workspace/lib/types/search';
import { SEARCH_SOURCES } from '@workspace/lib/types/search';
import { Elysia, t } from 'elysia';
import { requireNonGuest, requireSelf } from '../lib/auth/access';
import { aggregateFileSearch } from '../lib/drive/aggregate';
import { getHome } from '../lib/home';
import { resolveMail } from '../lib/mail/get-mail';
import { betterAuth } from './auth';

function isSource(value: string): value is SearchSource {
    return SEARCH_SOURCES.some((source) => source === value);
}

function dateOf(seconds: number | undefined): Date | undefined {
    return seconds === undefined ? undefined : new Date(seconds * 1000);
}

export const searchRouter = new Elysia({ name: 'search' })
    .use(betterAuth)

    .get(
        '/search/:ownerId',
        async ({ params, query, user }): Promise<SearchResponse> => {
            requireNonGuest(user);
            const sources = query.sources
                ?.split(',')
                .map((source) => source.trim())
                .filter(isSource);
            const searchMail = !sources || sources.includes('mail');
            const searchFile = !sources || sources.includes('file');
            const limit = query.limit ?? 20;

            // Pass user-typed names through verbatim; Mail.search() case-folds the standard ones.
            const mailboxes = query.mailbox
                ?.split(',')
                .map((mailbox) => mailbox.trim())
                .filter((mailbox) => mailbox.length > 0);
            const mailSearch = {
                q: query.q,
                limit,
                mailboxes,
                from: query.from,
                to: query.to,
                after: dateOf(query.after),
                before: dateOf(query.before),
                hasAttachment: query.hasAttachment,
            };

            if (parseOwnerId(params.ownerId).type === 'team' && searchMail && !searchFile) {
                const teamMail = await resolveMail(user, params.ownerId);
                return { mail: teamMail.search(mailSearch), file: [] };
            }

            requireSelf(params.ownerId, user.id);
            const home = await getHome(params.ownerId);
            const mail = searchMail ? home.mail.search(mailSearch) : [];

            let file: DrivePath[] = [];
            if (searchFile) {
                // ?teams fans the file source out over the caller's team memberships (self-only route).
                file = query.teams
                    ? await aggregateFileSearch(user, query.q, limit)
                    : home.drive.search({ q: query.q, limit });
            }
            return { mail, file };
        },
        {
            auth: true,
            query: t.Object({
                q: t.String({ maxLength: 256 }),
                sources: t.Optional(t.String()),
                mailbox: t.Optional(t.String()),
                from: t.Optional(t.String({ maxLength: 256 })),
                to: t.Optional(t.String({ maxLength: 256 })),
                after: t.Optional(t.Integer()),
                before: t.Optional(t.Integer()),
                hasAttachment: t.Optional(t.Boolean()),
                limit: t.Optional(t.Integer({ minimum: 1, maximum: 50 })),
                teams: t.Optional(t.String()),
            }),
        },
    );
