// The calls HTTP routes. A call window asks here whether it may be in the call at a place, with or without a login, and
// the people in it answer a knock, remove somebody or show a document. The rest lists the calls going on and keeps an
// owner's Meetings. The rules themselves are live-calls'; each place's own access is checked on the Home its URL names.

import { MEETING_TITLE_MAX_LENGTH, VISITOR_NAME_MAX_LENGTH } from '@workspace/lib/constants/call';
import type { CallAnswer, CallPlace, Meeting, OngoingCall } from '@workspace/lib/types/call';
import { KNOCK_ANSWERS, MEETING_ACCESS } from '@workspace/lib/types/call';
import type { Static } from 'elysia';
import { Elysia, t } from 'elysia';
import { clientIpKey, requireNonGuest, requireSelf, requireSelfOrMember } from '../lib/auth/access';
import {
    answerKnock,
    askForCall,
    meetingChanged,
    meetingDeleted,
    ongoingCallsFor,
    removeFromCall,
    showInCall,
} from '../lib/call/live-calls';
import { isCallsEnabled } from '../lib/config/env';
import { ApiError } from '../lib/core';
import { getSharedDrive } from '../lib/drive';
import { getHome } from '../lib/home';
import { referenceOfUser } from '../lib/user/references';
import { betterAuth } from './auth';
import { enumOf } from './shared-schemas';

const idSchema = t.String({ minLength: 1, maxLength: 64 });
const placeSchema = t.Union([t.Object({ mountId: idSchema, pathId: idSchema }), t.Object({ meetingId: idSchema })]);
const identitySchema = t.String({ minLength: 64, maxLength: 64 });
const titleSchema = t.String({ maxLength: MEETING_TITLE_MAX_LENGTH });
const accessSchema = enumOf(MEETING_ACCESS);

function placeOf(ownerId: string, place: Static<typeof placeSchema>): CallPlace {
    return { ownerId, ...place };
}

export const callsRouter = new Elysia({ name: 'calls' })
    .use(betterAuth)
    .onBeforeHandle(({ path }) => {
        if (path.startsWith('/calls/') && !isCallsEnabled()) throw new ApiError(404, 'This server offers no calls');
    })

    .post(
        '/calls/:ownerId/ask',
        async ({ params, body, user, request, server }): Promise<CallAnswer> => {
            const visitor = body.visitor && { key: body.visitor.key, name: body.visitor.name.trim() };
            if (visitor && !visitor.name) throw new ApiError(422, 'Type your name');
            const asker = { user, visitor, ip: clientIpKey(request, server) };
            return await askForCall(placeOf(params.ownerId, body.place), asker, body);
        },
        {
            body: t.Object({
                place: placeSchema,
                visitor: t.Optional(
                    t.Object({
                        key: t.String({ minLength: 32, maxLength: 64 }),
                        name: t.String({ minLength: 1, maxLength: VISITOR_NAME_MAX_LENGTH }),
                    }),
                ),
                knock: t.Optional(t.Boolean()),
                pass: t.Optional(t.String({ maxLength: 64 })),
                room: t.Optional(idSchema),
            }),
            linkAuth: true,
        },
    )

    .post(
        '/calls/:ownerId/answer',
        async ({ params, body, user }): Promise<{ success: boolean }> => {
            requireNonGuest(user);
            const { place } = body;
            await answerKnock(placeOf(params.ownerId, place), user, body.identity, body.answer, async (id, write) => {
                if (!('pathId' in place)) return;
                const drive = await getSharedDrive(params.ownerId, user);
                const add = [{ id, read: true, write }];
                // They are at the door already, so no mail tells them of the share.
                const options = { suppressShareEmail: 'all' } as const;
                await drive.updateACLDelta(place.mountId, place.pathId, { add }, user, options);
            });
            return { success: true };
        },
        {
            body: t.Object({ place: placeSchema, identity: identitySchema, answer: enumOf(KNOCK_ANSWERS) }),
            auth: true,
        },
    )

    .post(
        '/calls/:ownerId/remove',
        async ({ params, body, user }): Promise<{ success: boolean }> => {
            await removeFromCall(placeOf(params.ownerId, body.place), user, body.identity);
            return { success: true };
        },
        { body: t.Object({ place: placeSchema, identity: identitySchema }), auth: true },
    )

    .post(
        '/calls/:ownerId/show',
        async ({ params, body, user }): Promise<{ success: boolean }> => {
            await showInCall(placeOf(params.ownerId, body.place), user, body.path);
            return { success: true };
        },
        {
            body: t.Object({
                place: placeSchema,
                path: t.Nullable(t.Object({ ownerId: idSchema, mountId: idSchema, pathId: idSchema })),
            }),
            auth: true,
        },
    )

    .get(
        '/calls/:ownerId/live',
        async ({ params, user }): Promise<OngoingCall[]> => {
            requireSelf(params.ownerId, user.id);
            return await ongoingCallsFor(user);
        },
        { auth: true },
    )

    .get(
        '/calls/:ownerId/meetings',
        async ({ params, user }): Promise<Meeting[]> => {
            requireNonGuest(user);
            await requireSelfOrMember(params.ownerId, user.id);
            return await (await getHome(params.ownerId)).calls.listMeetings();
        },
        { auth: true },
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
            const meeting = await calls.updateMeeting(params.meetingId, body);
            meetingChanged(meeting);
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
            await meetingDeleted(params.ownerId, params.meetingId);
            return { success: true };
        },
        { auth: true },
    );
