// The routes of the mail app: mailboxes, messages, drafts, sending, attachments with their previews, import, and a
// whole mailbox as a zip. They also include the local delivery route that the mail server calls for each incoming
// message. The owner in the URL is the signed-in user or a team they are in, and resolveMail refuses anyone else, or an
// owner with no mailbox here. A server without hosted mail refuses all of them.

import { EML_MAX_BYTES, MAX_SEND_REFERENCES } from '@workspace/lib/constants/mail';
import { MAILBOX_NAME_MAX_LENGTH } from '@workspace/lib/constants/mailboxes';
import type { BulkResult } from '@workspace/lib/types/bulk';
import type { DrivePath } from '@workspace/lib/types/drive';
import { isEmlFile } from '@workspace/lib/types/file-kinds';
import type {
    DraftAttachmentUpload,
    Email,
    EmailDraft,
    ImportMailResult,
    MailboxPage,
    MaildirMailbox,
    NewDraft,
    SentMailResult,
} from '@workspace/lib/types/mail';
import { mailAttachmentName } from '@workspace/lib/types/mail';
import type { EmlPreview, IcsPreview, TextPreviewResult, VCardPreview } from '@workspace/lib/types/preview';
import type { ElysiaCustomStatusResponse, Static } from 'elysia';
import { Elysia, t } from 'elysia';
import { requireLocalhost, requireMailEnabled } from '../lib/auth/access';
import { getMailUploadMaxSize } from '../lib/config/enforcement';
import { ApiError, NOT_AN_EMAIL_FILE, readBoundedBodyBytes } from '../lib/core';
import { readImportSourceBytes } from '../lib/drive';
import { resolveMail } from '../lib/mail/get-mail';
import { attachFromDrive, mailboxDeliver, messageGet, saveAttachmentsToDrive } from '../lib/mail/mail';
import { serveMailExport } from '../lib/mail/mail-export';
import { answerMailMessage, answerMailPart, serveMailPart } from '../lib/mail/serve-mail-part';
import {
    assertEmlPreviewable,
    assertIcsPreviewable,
    assertVCardPreviewable,
    EML_FORMAT,
    getBytesEmlPreview,
    getBytesIcsPreview,
    getBytesTextPreview,
    getBytesVCardPreview,
    ICS_FORMAT,
    TEXT_FORMAT,
    VCARD_FORMAT,
} from '../lib/preview/preview-cache';
import { betterAuth } from './auth';
import {
    attachmentReferenceSchema,
    bulkIdsSchema,
    idSchema,
    importFromDriveSchema,
    integerParam,
} from './shared-schemas';

const EmailAddressSchema = t.Object({
    address: t.Optional(t.String()),
    name: t.String(),
    group: t.Optional(t.Array(t.Object({ address: t.Optional(t.String()), name: t.String() }))),
});

const AddressObjectSchema = t.Object({
    value: t.Array(EmailAddressSchema),
    text: t.String(),
});

const MailDraftSchema = t.Object({
    id: t.Optional(t.String()),
    subject: t.Optional(t.String()),
    from: t.Optional(AddressObjectSchema),
    to: t.Optional(AddressObjectSchema),
    cc: t.Optional(AddressObjectSchema),
    bcc: t.Optional(AddressObjectSchema),
    text: t.Optional(t.String()),
    html: t.Optional(t.String()),
    messageId: t.Optional(t.String()),
    inReplyTo: t.Optional(t.String()),
    references: t.Optional(t.Union([t.Array(t.String()), t.String()])),
    driveReferences: t.Optional(t.Array(attachmentReferenceSchema, { maxItems: MAX_SEND_REFERENCES })),
    repliedToId: t.Optional(t.String()),
});
// Elysia strips a field the schema doesn't name, so one added to NewDraft alone fails to compile here.
type _MailDraftSchemaCoversNewDraft =
    Exclude<keyof NewDraft, keyof Static<typeof MailDraftSchema>> extends never ? true : never;
const _mailDraftSchemaCheck: _MailDraftSchemaCoversNewDraft = true;
void _mailDraftSchemaCheck;

const MailboxNameSchema = t.Object({ name: t.String({ maxLength: MAILBOX_NAME_MAX_LENGTH }) });

const KeepAttachmentsSchema = t.Optional(t.Array(t.Object({ filename: t.String(), size: t.Integer() })));

// The :fileName segment is decoration: both byte routes take the served name from the part itself.
const AttachmentParamsSchema = t.Object({
    ownerId: t.String(),
    id: t.String(),
    index: integerParam,
    fileName: t.String(),
});

// The preview routes address the same part, without that decoration.
const AttachmentPreviewParamsSchema = t.Omit(AttachmentParamsSchema, ['fileName']);

export const mailRouter = new Elysia({ name: 'mail' })
    .use(betterAuth)
    // A server without hosted mail has no Maildir open behind any of these routes.
    .onBeforeHandle(() => requireMailEnabled())
    // Postfix delivers incoming mail here from its own container, and has no account to sign in with. So the route
    // takes only callers on a trusted network.
    .post(
        '/mail/deliver/:to',
        async ({ params, body, request, server }): Promise<string> => {
            requireLocalhost(request, server);
            return await mailboxDeliver(params.to, body);
        },
        {
            parse: 'arrayBuffer',
            // The per-message size cap is Postfix's `message_size_limit`.
            body: t.ArrayBuffer(),
        },
    )
    .get(
        '/mail/:ownerId/mailboxes',
        async ({ params, user }): Promise<MaildirMailbox[]> => {
            return await (await resolveMail(user, params.ownerId)).mailboxesList();
        },
        { auth: true },
    )
    .post(
        '/mail/:ownerId/mailboxes',
        async ({ params, body, user }): Promise<MaildirMailbox> => {
            return await (await resolveMail(user, params.ownerId)).mailboxCreate(body.name);
        },
        { auth: true, body: MailboxNameSchema },
    )
    .get(
        '/mail/:ownerId/export',
        async ({ params, request, user, session }): Promise<Response> => {
            // Elysia answers a HEAD by reading the whole body to count it, which here is the whole mailbox.
            if (request.method === 'HEAD') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
            return serveMailExport(await resolveMail(user, params.ownerId), params.ownerId, session.id);
        },
        { auth: true },
    )
    .get(
        '/mail/:ownerId/mailbox/:mailboxPath',
        async ({ params, query, user }): Promise<MailboxPage> => {
            return await (await resolveMail(user, params.ownerId)).mailboxGet(params.mailboxPath, query);
        },
        {
            auth: true,
            query: t.Object({
                limit: t.Optional(t.Integer({ minimum: 1, maximum: 500 })),
                beforeReceivedAt: t.Optional(t.Integer()),
                beforeId: t.Optional(t.String()),
            }),
        },
    )
    .put(
        '/mail/:ownerId/mailbox/:mailboxPath',
        async ({ params, body, user }): Promise<MaildirMailbox> => {
            return await (await resolveMail(user, params.ownerId)).mailboxRename(params.mailboxPath, body.name);
        },
        { auth: true, body: MailboxNameSchema },
    )
    // Its mail moves to Trash before this answers, minutes for a large folder, so the request is exempt from the
    // server-wide idle timeout and holds the Home, as the import does.
    .delete(
        '/mail/:ownerId/mailbox/:mailboxPath',
        async ({ params, request, user, server }): Promise<void> => {
            const mail = await resolveMail(user, params.ownerId);
            server?.timeout(request, 0);
            await mail.home.withHomeHeld(() => mail.mailboxDelete(params.mailboxPath));
        },
        { auth: true },
    )
    .get(
        '/mail/:ownerId/message/:id',
        async ({ params, request, user }): Promise<Email> => {
            return await messageGet(await resolveMail(user, params.ownerId), params.id, request.signal);
        },
        { auth: true },
    )
    .get(
        '/mail/:ownerId/message/:id/download',
        async ({ params, request, user, set }): Promise<ArrayBuffer | ElysiaCustomStatusResponse<304>> => {
            return await answerMailMessage(await resolveMail(user, params.ownerId), params.id, request, set);
        },
        { auth: true },
    )
    .put(
        '/mail/:ownerId/message/move',
        async ({ params, body, user }): Promise<BulkResult> => {
            return await (await resolveMail(user, params.ownerId)).messagesMove(body.ids, body.mailbox);
        },
        {
            auth: true,
            body: t.Object({ ids: bulkIdsSchema, mailbox: idSchema }),
        },
    )
    // For good: a delete into Trash is a move.
    .post(
        '/mail/:ownerId/message/delete',
        async ({ params, body, user }): Promise<BulkResult> => {
            return await (await resolveMail(user, params.ownerId)).messagesDelete(body.ids);
        },
        {
            auth: true,
            body: t.Object({ ids: bulkIdsSchema }),
        },
    )
    .put(
        '/mail/:ownerId/message/flags',
        async ({ params, body, user }): Promise<BulkResult> => {
            return await (await resolveMail(user, params.ownerId)).messagesSetFlags(body.ids, body);
        },
        {
            auth: true,
            body: t.Object({
                ids: bulkIdsSchema,
                read: t.Optional(t.Boolean()),
                flagged: t.Optional(t.Boolean()),
            }),
        },
    )
    .put(
        '/mail/:ownerId/message/draft',
        async ({ params, body, user }): Promise<EmailDraft> => {
            return await (await resolveMail(user, params.ownerId)).messageHandleDraft(body.mail, {
                tempAttachmentIds: body.tempAttachmentIds,
                keepAttachments: body.keepAttachments,
            });
        },
        {
            auth: true,
            body: t.Object({
                mail: MailDraftSchema,
                tempAttachmentIds: t.Optional(t.Array(t.String())),
                keepAttachments: KeepAttachmentsSchema,
            }),
        },
    )
    .post(
        '/mail/:ownerId/message/draft/attachment',
        async ({ params, user, request }): Promise<DraftAttachmentUpload> => {
            const mail = await resolveMail(user, params.ownerId);
            return await mail.uploadDraftAttachment(request, await getMailUploadMaxSize(params.ownerId));
        },
        {
            auth: true,
            parse: 'none',
        },
    )
    .post(
        '/mail/:ownerId/message/draft/attachment-from-drive',
        async ({ params, body, user }): Promise<DraftAttachmentUpload> => {
            const mail = await resolveMail(user, params.ownerId);
            return await attachFromDrive(mail, user, body.sourceOwnerId, body.sourceMountId, body.sourcePathId);
        },
        {
            auth: true,
            body: importFromDriveSchema,
        },
    )
    .post(
        '/mail/:ownerId/message/send',
        async ({ params, body, user }): Promise<SentMailResult> => {
            return await (await resolveMail(user, params.ownerId)).messageSend(body.mail, user, {
                keepAttachments: body.keepAttachments,
                grantAccessRefIds: body.grantAccessRefIds,
            });
        },
        {
            auth: true,
            body: t.Object({
                mail: MailDraftSchema,
                keepAttachments: KeepAttachmentsSchema,
                grantAccessRefIds: t.Optional(t.Array(t.String(), { maxItems: MAX_SEND_REFERENCES })),
            }),
        },
    )
    .post(
        '/mail/:ownerId/message/:id/attachments/save-to-drive',
        async ({ params, body, user }): Promise<DrivePath[]> => {
            return await saveAttachmentsToDrive(
                await resolveMail(user, params.ownerId),
                user,
                params.id,
                body.indexes,
                body.targetOwnerId,
                body.targetMountId,
                body.targetParentId,
            );
        },
        {
            auth: true,
            body: t.Object({
                indexes: t.Array(t.Integer()),
                targetOwnerId: t.String(),
                targetMountId: t.String(),
                targetParentId: t.String(),
            }),
        },
    )
    .get(
        '/mail/:ownerId/message/:id/attachment/:index/:fileName',
        async ({ params, request, user, set }): Promise<Response | ElysiaCustomStatusResponse<304>> => {
            const index = Number(params.index);
            return answerMailPart(await resolveMail(user, params.ownerId), params.id, index, request, set, (att) =>
                serveMailPart(att, index, 'attachment', request.headers.get('range')),
            );
        },
        { auth: true, params: AttachmentParamsSchema },
    )
    .get(
        '/mail/:ownerId/message/:id/attachment/:index/embed/:fileName',
        async ({ params, request, user, set }): Promise<Response | ElysiaCustomStatusResponse<304>> => {
            const index = Number(params.index);
            return answerMailPart(await resolveMail(user, params.ownerId), params.id, index, request, set, (att) =>
                serveMailPart(att, index, 'inline', request.headers.get('range')),
            );
        },
        { auth: true, params: AttachmentParamsSchema },
    )
    // A preview runs Drive's renderers on the part's bytes. It takes two segments after the index because the sender
    // names the part, and a part named like a one-segment preview route would shadow it.
    .get(
        '/mail/:ownerId/message/:id/attachment/:index/preview/text',
        async ({ params, request, user, set }): Promise<TextPreviewResult | ElysiaCustomStatusResponse<304>> => {
            const index = Number(params.index);
            const mail = await resolveMail(user, params.ownerId);
            return answerMailPart(
                mail,
                params.id,
                index,
                request,
                set,
                async (att) => {
                    const name = mailAttachmentName(att, index);
                    const preview = await getBytesTextPreview(att.content, name, att.contentType, att.charset);
                    if (!preview) throw new ApiError(404, 'No preview available');
                    return preview;
                },
                TEXT_FORMAT,
            );
        },
        { auth: true, params: AttachmentPreviewParamsSchema },
    )
    .get(
        '/mail/:ownerId/message/:id/attachment/:index/preview/vcard',
        async ({ params, request, user, set }): Promise<VCardPreview | ElysiaCustomStatusResponse<304>> => {
            const index = Number(params.index);
            const mail = await resolveMail(user, params.ownerId);
            return answerMailPart(
                mail,
                params.id,
                index,
                request,
                set,
                (att) => {
                    assertVCardPreviewable(mailAttachmentName(att, index), att.contentType, att.size);
                    // A copy, because content is a view over the whole parsed message, and all of it would cross
                    // to the transform process.
                    return getBytesVCardPreview(new Uint8Array(att.content).buffer);
                },
                VCARD_FORMAT,
            );
        },
        { auth: true, params: AttachmentPreviewParamsSchema },
    )
    .get(
        '/mail/:ownerId/message/:id/attachment/:index/preview/eml',
        async ({ params, request, user, set }): Promise<EmlPreview | ElysiaCustomStatusResponse<304>> => {
            const index = Number(params.index);
            const mail = await resolveMail(user, params.ownerId);
            return answerMailPart(
                mail,
                params.id,
                index,
                request,
                set,
                (att) => {
                    assertEmlPreviewable(mailAttachmentName(att, index), att.contentType, att.size);
                    // A copy, for the reason the cards route copies: only the part crosses to the transform process.
                    return getBytesEmlPreview(new Uint8Array(att.content).buffer);
                },
                EML_FORMAT,
            );
        },
        { auth: true, params: AttachmentPreviewParamsSchema },
    )
    .get(
        '/mail/:ownerId/message/:id/attachment/:index/preview/ics',
        async ({ params, request, user, set }): Promise<IcsPreview | ElysiaCustomStatusResponse<304>> => {
            const index = Number(params.index);
            const mail = await resolveMail(user, params.ownerId);
            return answerMailPart(
                mail,
                params.id,
                index,
                request,
                set,
                (att) => {
                    assertIcsPreviewable(mailAttachmentName(att, index), att.contentType, att.size);
                    // A copy, for the reason the cards route copies: only the part crosses to the transform process.
                    return getBytesIcsPreview(new Uint8Array(att.content).buffer);
                },
                ICS_FORMAT,
            );
        },
        { auth: true, params: AttachmentPreviewParamsSchema },
    )
    .post(
        '/mail/:ownerId/import',
        async ({ params, request, user, server }): Promise<ImportMailResult> => {
            const mail = await resolveMail(user, params.ownerId);
            // The whole message uploads, parses and indexes before this answers. At EML_MAX_BYTES that
            // outlasts any server-wide idleTimeout, so exempt this request.
            server?.timeout(request, 0);
            return await mail.home.withHomeHeld(async () => {
                const bytes = await readBoundedBodyBytes(request, EML_MAX_BYTES);
                return await mail.messageImport(Buffer.from(bytes));
            });
        },
        { auth: true, parse: 'none' },
    )
    .post(
        '/mail/:ownerId/import-from-drive',
        async ({ params, body, request, user, server }): Promise<ImportMailResult> => {
            const mail = await resolveMail(user, params.ownerId);
            // The same idle-timeout exemption as the raw import route: silent until the message is indexed.
            server?.timeout(request, 0);
            return await mail.home.withHomeHeld(async () => {
                const bytes = await readImportSourceBytes(user, body, {
                    accepts: isEmlFile,
                    rejection: NOT_AN_EMAIL_FILE,
                    maxBytes: EML_MAX_BYTES,
                });
                return await mail.messageImport(Buffer.from(bytes));
            });
        },
        {
            body: importFromDriveSchema,
            auth: true,
        },
    );
