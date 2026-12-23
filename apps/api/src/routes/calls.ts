// The calls HTTP routes. A call page asks here whether it may be in a Meeting's call, with or without a login, and a list
// of meetings asks who is in theirs. The people in a call answer a knock, remove somebody or show a document. The rest
// keeps an owner's Meetings. The rules themselves are live-calls'.

import { MAX_MEETINGS_ASKED, MEETING_TITLE_MAX_LENGTH, VISITOR_NAME_MAX_LENGTH } from '@workspace/lib/constants/call';
import type { CallAnswer, Meeting } from '@workspace/lib/types/call';
import { KNOCK_ANSWERS, MEETING_ACCESS } from '@workspace/lib/types/call';
import { Elysia, t } from 'elysia';
import { clientIpKey, requireNonGuest, requireSelfOrMember } from '../lib/auth/access';
import { answerKnock, askForCalls, removeFromCall, showInCall } from '../lib/call/live-calls';
import { ApiError } from '../lib/core';
import { getHome } from '../lib/home';
import { referenceOfUser } from '../lib/user/references';
import { betterAuth } from './auth';
import { enumOf } from './shared-schemas';

const idSchema = t.String({ minLength: 1, maxLength: 64 });
const identitySchema = t.String({ minLength: 64, maxLength: 64 });
const titleSchema = t.String({ maxLength: MEETING_TITLE_MAX_LENGTH });
const accessSchema = enumOf(MEETING_ACCESS);

export const callsRouter = new Elysia({ name: 'calls' })
    .use(betterAuth)

    .post(
        '/calls/:ownerId/ask',
        async ({ params: { ownerId }, body, user, request, server }): Promise<(CallAnswer | null)[]> => {
            const visitor = body.visitor && { key: body.visitor.key, name: body.visitor.name.trim() };
            if (visitor && !visitor.name) throw new ApiError(422, 'Type your name');
            const asker = { user, visitor, ip: clientIpKey(request, server) };
            const meetings = body.meetingIds.map((meetingId) => ({ ownerId, meetingId }));
            return await askForCalls(meetings, asker, body);
        },
        {
            body: t.Object({
                // Always a list, even of one.
                meetingIds: t.Array(idSchema, { minItems: 1, maxItems: MAX_MEETINGS_ASKED }),
                visitor: t.Optional(
                    t.Object({
                        key: t.String({ minLength: 32, maxLength: 64 }),
                        name: t.String({ minLength: 1, maxLength: VISITOR_NAME_MAX_LENGTH }),
                    }),
                ),
                join: t.Optional(t.Boolean()),
                knock: t.Optional(t.Boolean()),
                room: t.Optional(idSchema),
            }),
            linkAuth: true,
        },
    )

    .post(
        '/calls/:ownerId/answer',
        async ({ params: { ownerId }, body, user }): Promise<{ success: boolean }> => {
            requireNonGuest(user);
            const { meetingId, identity, answer } = body;
            await answerKnock({ ownerId, meetingId }, user, identity, answer);
            return { success: true };
        },
        {
            body: t.Object({ meetingId: idSchema, identity: identitySchema, answer: enumOf(KNOCK_ANSWERS) }),
            auth: true,
        },
    )

    .post(
        '/calls/:ownerId/remove',
        async ({ params: { ownerId }, body, user }): Promise<{ success: boolean }> => {
            requireNonGuest(user);
            await removeFromCall({ ownerId, meetingId: body.meetingId }, user, body.identity);
            return { success: true };
        },
        { body: t.Object({ meetingId: idSchema, identity: identitySchema }), auth: true },
    )

    .post(
        '/calls/:ownerId/show',
        async ({ params: { ownerId }, body, user }): Promise<{ success: boolean }> => {
            requireNonGuest(user);
            await showInCall({ ownerId, meetingId: body.meetingId }, user, body.path);
            return { success: true };
        },
        {
            body: t.Object({
                meetingId: idSchema,
                path: t.Nullable(t.Object({ ownerId: idSchema, mountId: idSchema, pathId: idSchema })),
            }),
            auth: true,
        },
    )

    .post(
        '/calls/:ownerId/meetings',
        async ({ params, body, user }): Promise<Meeting> => {
            requireNonGuest(user);
            await requireSelfOrMember(params.ownerId, user.id);
            const { calls } = await getHome(params.ownerId);
            return await calls.createMeeting(body.title.trim(), body.access, referenceOfUser(user));
        },
        { body: t.Object({ title: titleSchema, access: accessSchema }), auth: true },
    )

    .patch(
        '/calls/:ownerId/meetings/:meetingId',
        async ({ params, body, user }): Promise<Meeting> => {
            requireNonGuest(user);
            await requireSelfOrMember(params.ownerId, user.id);
            const { calls } = await getHome(params.ownerId);
            const meeting = await calls.updateMeeting(params.meetingId, { ...body, title: body.title?.trim() });
            if (!meeting) throw new ApiError(404, 'Meeting not found');
            return meeting;
        },
        {
            body: t.Object({ title: t.Optional(titleSchema), access: t.Optional(accessSchema) }, { minProperties: 1 }),
            auth: true,
        },
    )

    .delete(
        '/calls/:ownerId/meetings/:meetingId',
        async ({ params, user }): Promise<{ success: boolean }> => {
            requireNonGuest(user);
            await requireSelfOrMember(params.ownerId, user.id);
            const { calls } = await getHome(params.ownerId);
            await calls.deleteMeeting(params.meetingId);
            return { success: true };
        },
        { auth: true },
    );
