// The chat HTTP routes, for example the wizard that creates a chat with its members, and the messages
// of one chat room. The room is a .eigenchat file in Drive, so a chat in another owner's drive goes
// through SharedDrive, which checks the access before ChatRoom does the work. A member is a person's
// reference or a typed address. A chat's first page of messages counts as an open on the user's Recent page.

import type { ChatMatch, ChatMessage } from '@workspace/lib/types/chat';
import { CHAT_MEMBER_KINDS } from '@workspace/lib/types/chat';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_TYPE_CHAT, stripEigenExtension, withEigenExtension } from '@workspace/lib/types/drive';
import type { InviteResult } from '@workspace/lib/types/drive-access';
import type { Reference } from '@workspace/lib/types/owner';
import { parseOwnerId } from '@workspace/lib/types/owner';
import { EMAIL_MAX_LENGTH } from '@workspace/lib/validation';
import { Elysia, t } from 'elysia';
import { requireNonGuest, requireSelf, requireTeamAccess } from '../lib/auth/access';
import { findChatsByMembers } from '../lib/chat/find-by-members';
import { ApiError } from '../lib/core/errors';
import type { Drive } from '../lib/drive';
import { getDrive, getSharedDrive } from '../lib/drive';
import { callerOf } from '../lib/drive/acl';
import { folderIn, withFreeName } from '../lib/drive/naming';
import { recordOpened } from '../lib/drive/recent';
import { getTeamHome } from '../lib/home';
import { getMemberships } from '../lib/user';
import { acceptReference } from '../lib/user/references';
import { betterAuth } from './auth';
import { attachmentReferenceSchema, emailSchema } from './shared-schemas';

const MAX_CHAT_MEMBERS = 100;
const MESSAGE_MAX_LENGTH = 50000;

// A team is refused, because a team chat is one in the team's drive, with the team's members in it.
function acceptMembers(values: readonly string[]): Promise<Reference[]> {
    return Promise.all(values.map((value) => acceptReference(value, CHAT_MEMBER_KINDS)));
}

export const chatRouter = new Elysia({ name: 'chat' })
    .use(betterAuth)

    // The wizard opens a chat with the same members instead of making a second. A guest starts no chat, and the
    // refusal of an address no member holds would tell them who has an account.
    .get(
        '/chat/:ownerId/rooms/by-members',
        async ({ params, query, user }): Promise<{ matches: ChatMatch[] }> => {
            requireNonGuest(user);
            requireSelf(params.ownerId, user.id);
            const values = (query.members ?? '').split(',').filter((value) => value.trim() !== '');
            if (values.length === 0) throw new ApiError(400, 'At least one member is required');
            if (values.length > MAX_CHAT_MEMBERS) {
                throw new ApiError(422, `A chat takes at most ${MAX_CHAT_MEMBERS} members`);
            }
            const drive = await getDrive(user);
            return { matches: await findChatsByMembers(drive, user, await acceptMembers(values)) };
        },
        {
            // One address plus its comma per member, so the string cap matches the member cap.
            query: t.Object({
                members: t.Optional(t.String({ maxLength: MAX_CHAT_MEMBERS * (EMAIL_MAX_LENGTH + 1) })),
            }),
            auth: true,
        },
    )

    // The wizard's create step: the chat is created and shared in one request, in the `Chats` folder
    // unless the client names one. A team chat takes no members, because the team's members are in it.
    .post(
        '/chat/:ownerId/:mountId/rooms',
        async ({ params, body, user }): Promise<DrivePath> => {
            requireNonGuest(user);

            const owner = parseOwnerId(params.ownerId);
            const isTeam = owner.type === 'team';
            let drive: Drive;
            if (isTeam) {
                await requireTeamAccess(user.id, owner.id);
                drive = (await getTeamHome(params.ownerId)).drive;
            } else {
                requireSelf(params.ownerId, user.id);
                drive = await getDrive(user);
            }

            const members = await acceptMembers(body.members ?? []);
            if (!isTeam && members.length === 0) throw new ApiError(422, 'At least one member is required');
            // The wizard checks this too, but the route must, because an empty name would create and share
            // a bare '.eigenchat' dotfile.
            const fileName = body.fileName.trim().normalize('NFC');
            if (!fileName) throw new ApiError(422, 'A chat name is required');

            // A thread is shared with its document, so it takes no members of its own.
            if (!isTeam && body.parentId && (await drive.findContainerPath(params.mountId, body.parentId))) {
                throw new ApiError(400, 'A chat with members cannot be inside a document');
            }

            const parentId = body.parentId ?? (await drive.ensureChatsFolder(params.mountId, user));

            // A chat the wizard named gets a free name beside its siblings, and a typed name is a 409 on a clash.
            // The free name is picked with the extension on, as the siblings are stored, and create adds it again.
            const create = (name: string) => drive.create(params.mountId, parentId, name, DRIVE_TYPE_CHAT, user);
            let chat: DrivePath;
            if (body.dedupeName) {
                const { mount } = await drive.resolveFile(params.mountId, parentId);
                const desired = withEigenExtension(fileName, DRIVE_TYPE_CHAT);
                chat = await withFreeName(folderIn(mount, parentId), desired, (name) =>
                    create(stripEigenExtension(name)),
                );
            } else {
                chat = await create(fileName);
            }

            // A wizard chat is shared from the start, so a failed share deletes the new chat. No share email goes
            // out, but the notification and the event still do.
            if (!isTeam) {
                try {
                    await drive.updateACLDelta(
                        params.mountId,
                        chat.id,
                        { add: members.map((id) => ({ id, read: true, write: true })) },
                        undefined,
                        undefined,
                        user,
                        { suppressShareEmail: 'registered' },
                    );
                } catch (err) {
                    await drive.deletePath(params.mountId, chat.id, user).catch((e) => {
                        console.warn(`Failed to trash orphaned chat ${chat.id} after share failure:`, e);
                    });
                    await drive.permanentlyDelete(params.mountId, chat.id, user).catch((e) => {
                        console.warn(`Failed to purge orphaned chat ${chat.id} after share failure:`, e);
                    });
                    throw err;
                }
            }

            const created = await drive.getPath(params.mountId, chat.id);
            if (!created) throw new ApiError(500, 'Failed to load created chat');
            return created;
        },
        {
            body: t.Object({
                parentId: t.Optional(t.String()),
                fileName: t.String(),
                members: t.Optional(t.Array(emailSchema, { maxItems: MAX_CHAT_MEMBERS })),
                dedupeName: t.Optional(t.Boolean()),
            }),
            auth: true,
        },
    )

    .get(
        '/chat/:ownerId/:mountId/:chatId/messages',
        async ({ params, query, user }): Promise<ChatMessage[]> => {
            const drive = await getSharedDrive(params.ownerId, user);
            const chat = await drive.getChat(params.mountId, params.chatId);
            const { before, after, limit = 50 } = query;
            if (before && after) throw new ApiError(400, 'A read takes before or after, not both');
            const viewer = callerOf(user, await getMemberships(user.id));
            const cursor = after ? { after } : before ? { before } : undefined;
            const messages = await chat.getMessagesForUser(viewer, limit, cursor);
            // An older or a newer page is of a chat already open, and a comment thread opens with its document.
            if (!cursor && !chat.containerPath) recordOpened(user, chat.path);
            return messages;
        },
        {
            query: t.Object({
                before: t.Optional(t.String({ minLength: 1, maxLength: 64 })),
                after: t.Optional(t.String({ minLength: 1, maxLength: 64 })),
                limit: t.Optional(t.Integer({ minimum: 1, maximum: 200 })),
            }),
            auth: true,
        },
    )

    .post(
        '/chat/:ownerId/:mountId/:chatId/messages',
        async ({ params, body, user }): Promise<ChatMessage> => {
            const drive = await getSharedDrive(params.ownerId, user);
            if (!(await drive.canWrite(params.mountId, params.chatId, user))) {
                throw new ApiError(403, 'No write permission');
            }
            const chat = await drive.getChat(params.mountId, params.chatId);
            return await chat.postMessage(
                user,
                body.content,
                body.type || 'message',
                body.whisperTo,
                body.replyTo,
                body.attachments,
            );
        },
        {
            body: t.Object({
                content: t.String({ maxLength: MESSAGE_MAX_LENGTH }),
                type: t.Optional(t.Union([t.Literal('message'), t.Literal('emote'), t.Literal('whisper')])),
                whisperTo: t.Optional(t.String()),
                replyTo: t.Optional(t.String()),
                attachments: t.Optional(t.Array(t.Union([t.String(), attachmentReferenceSchema]))),
            }),
            auth: true,
        },
    )

    .patch(
        '/chat/:ownerId/:mountId/:chatId/messages/:messageId',
        async ({ params, body, user }): Promise<ChatMessage> => {
            const drive = await getSharedDrive(params.ownerId, user);
            if (!(await drive.canWrite(params.mountId, params.chatId, user))) {
                throw new ApiError(403, 'No write permission');
            }
            const chat = await drive.getChat(params.mountId, params.chatId);
            return await chat.editMessage(
                params.messageId,
                body.content,
                callerOf(user, await getMemberships(user.id)),
            );
        },
        {
            body: t.Object({ content: t.String({ maxLength: MESSAGE_MAX_LENGTH }) }),
            auth: true,
        },
    )

    .delete(
        '/chat/:ownerId/:mountId/:chatId/messages/:messageId',
        async ({ params, user }): Promise<{ success: boolean }> => {
            const drive = await getSharedDrive(params.ownerId, user);
            if (!(await drive.canWrite(params.mountId, params.chatId, user))) {
                throw new ApiError(403, 'No write permission');
            }
            const chat = await drive.getChat(params.mountId, params.chatId);
            await chat.deleteMessage(params.messageId, callerOf(user, await getMemberships(user.id)));
            return { success: true };
        },
        { auth: true },
    )

    .post(
        '/chat/:ownerId/:mountId/:chatId/invite',
        async ({ params, body, user }): Promise<InviteResult> => {
            // An invite shares the chat, which a guest may not, as on the ACL route.
            requireNonGuest(user);
            const drive = await getSharedDrive(params.ownerId, user);
            return await drive.inviteToChat(params.mountId, params.chatId, body.member, user);
        },
        {
            body: t.Object({ member: emailSchema }),
            auth: true,
        },
    );
