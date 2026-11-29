// The signed-in lookup of who a reference is, such as the author of a message or the person on a share entry: a
// member's name, photo and address, a former member's name, a team's name, an address as itself. Members and guests
// ask it; a visitor on a public link has only the public routes. It acts on no Home, so its path has no owner id.

import { MAX_PUBLIC_USERS_PER_BATCH } from '@workspace/lib/constants/public';
import type { Person } from '@workspace/lib/types/public';
import { MAX_EMAIL_LENGTH } from '@workspace/lib/validation';
import { Elysia, t } from 'elysia';
import { lookUpReferences } from '../lib/user/references';
import { betterAuth } from './auth';

export const usersRouter = new Elysia({ name: 'users' })
    .use(betterAuth)
    .post('/users/lookup', async ({ body }): Promise<Record<string, Person>> => lookUpReferences(body.ids), {
        auth: true,
        // The longest reference is an address.
        body: t.Object({
            ids: t.Array(t.String({ maxLength: MAX_EMAIL_LENGTH }), { maxItems: MAX_PUBLIC_USERS_PER_BATCH }),
        }),
    });
