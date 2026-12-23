import { beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { DraftUpdateOptions, Email, EmailDraft } from '@workspace/lib/types/mail';
import { getHome } from '../../lib/home';
import { MaildirStore } from '../../lib/mail/maildir-store';
import * as mailer from '../../lib/mailer/mailer';
import { whileDiskFull } from '../full-disk-test-helpers';
import { cleanMailInProcess, mailboxRows, mailRootOf } from '../mail-test-helpers';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    call,
    driveGet,
    driveUpload,
    firstMountId,
    getTestContext,
    putDraft,
    sendJson,
    uploadDraftAttachment,
} from '../setup';
import { findOrFail } from '../wait-test-helpers';

cleanMailInProcess();

const named = (parts: EmailDraft['attachments']) => parts.map((a) => ({ filename: a.filename ?? '', size: a.size }));

describe('Mail — Draft Attachments', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    test('upload returns tempId, filename, size, contentType', async () => {
        const file = new File(['hello-upload'], 'hello.txt', { type: 'text/plain' });
        const result = await uploadDraftAttachment(ctx.alice.user.sessionToken, ctx.alice.user.id, file);
        expect(result.tempId).toBeString();
        expect(result.tempId.length).toBeGreaterThan(8);
        expect(result.filename).toBe('hello.txt');
        expect(result.size).toBe('hello-upload'.length);
        expect(result.contentType).toStartWith('text/plain');
    });

    test('upload rejects empty request with 400', async () => {
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/mail/${ctx.alice.user.id}/message/draft/attachment`,
            {
                method: 'POST',
                body: new FormData(),
            },
        );
        expect(res.status).toBeGreaterThanOrEqual(400);
    });

    test('saving a draft with tempAttachmentIds embeds the attachment into the EML', async () => {
        const file = new File(['pdf-bytes-stub'], 'invoice.pdf', { type: 'application/pdf' });
        const uploaded = await uploadDraftAttachment(ctx.alice.user.sessionToken, ctx.alice.user.id, file);

        const draft = await putDraft(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            {
                subject: 'With attachment',
                to: {
                    value: [{ address: 'bob@test.eigen.is', name: 'Bob' }],
                    text: 'Bob <bob@test.eigen.is>',
                },
                text: 'see attached',
                html: '<p>see attached</p>',
                isDraft: true,
                mailbox: 'Drafts',
            },
            { tempAttachmentIds: [uploaded.tempId] },
        );

        expect(draft.mailbox).toBe('Drafts');
        expect(draft.attachments).toBeArray();
        expect(draft.attachments.length).toBe(1);
        const att = draft.attachments[0];
        expect(att.filename).toBe('invoice.pdf');
        expect(att.contentType).toStartWith('application/pdf');
    });

    test('re-saving a draft without tempIds preserves existing attachments', async () => {
        const file = new File(['keep-me'], 'keep.txt', { type: 'text/plain' });
        const uploaded = await uploadDraftAttachment(ctx.alice.user.sessionToken, ctx.alice.user.id, file);

        const first = await putDraft(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            {
                subject: 'Will re-save',
                to: {
                    value: [{ address: 'bob@test.eigen.is', name: 'Bob' }],
                    text: 'Bob <bob@test.eigen.is>',
                },
                text: 'first',
                html: '<p>first</p>',
                isDraft: true,
                mailbox: 'Drafts',
            },
            { tempAttachmentIds: [uploaded.tempId] },
        );
        expect(first.attachments.length).toBe(1);

        const second = await putDraft(ctx.alice.user.sessionToken, ctx.alice.user.id, {
            ...first,
            subject: 'Will re-save',
            text: 'second body',
            html: '<p>second body</p>',
            isDraft: true,
            mailbox: 'Drafts',
        });
        expect(second.id).toBe(first.id);
        expect(second.attachments.length).toBe(1);
        expect(second.attachments[0].filename).toBe('keep.txt');
        expect(second.text?.trim()).toBe('second body');
    });

    test('sending a draft preserves attachments into the Sent mailbox', async () => {
        // In test env (localhost domain, non-production), sendMail() in ../lib/mailer/mailer
        // short-circuits to a console.log and returns true — no SMTP mock needed.
        const file = new File(['sent-bytes'], 'report.csv', { type: 'text/csv' });
        const uploaded = await uploadDraftAttachment(ctx.alice.user.sessionToken, ctx.alice.user.id, file);

        const draft = await putDraft(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            {
                subject: 'Please review',
                to: {
                    value: [{ address: 'bob@test.eigen.is', name: 'Bob' }],
                    text: 'Bob <bob@test.eigen.is>',
                },
                text: 'csv attached',
                html: '<p>csv attached</p>',
                isDraft: true,
                mailbox: 'Drafts',
            },
            { tempAttachmentIds: [uploaded.tempId] },
        );
        expect(draft.attachments.length).toBe(1);

        const sendRes = await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/message/send`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mail: draft }),
        });
        expect(sendRes.status).toBe(200);

        const sentList = await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/mailbox/Sent`);
        const sent = await mailboxRows(sentList);
        expect(findOrFail(sent, (m) => m.id === draft.id).hasAttachments).toBe(true);
    });

    test('empty tempAttachmentIds array is equivalent to undefined', async () => {
        const file = new File(['temp-eq'], 'temp-eq.txt', { type: 'text/plain' });
        const uploaded = await uploadDraftAttachment(ctx.alice.user.sessionToken, ctx.alice.user.id, file);

        const withExplicitEmpty = await putDraft(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            {
                subject: 'Explicit empty',
                to: {
                    value: [{ address: 'bob@test.eigen.is', name: 'Bob' }],
                    text: 'Bob <bob@test.eigen.is>',
                },
                text: 'v1',
                html: '<p>v1</p>',
            },
            { tempAttachmentIds: [uploaded.tempId] },
        );
        expect(withExplicitEmpty.attachments.length).toBe(1);

        const reSaveEmptyArray = await putDraft(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            {
                id: withExplicitEmpty.id,
                subject: 'Explicit empty',
                to: withExplicitEmpty.to,
                text: 'v2',
                html: '<p>v2</p>',
            },
            { tempAttachmentIds: [] },
        );
        expect(reSaveEmptyArray.attachments.length).toBe(1);

        const reSaveUndefined = await putDraft(ctx.alice.user.sessionToken, ctx.alice.user.id, {
            id: reSaveEmptyArray.id,
            subject: 'Explicit empty',
            to: reSaveEmptyArray.to,
            text: 'v3',
            html: '<p>v3</p>',
        });
        expect(reSaveUndefined.attachments.length).toBe(1);
    });

    test('concurrent uploads on same draft, single save with both tempIds', async () => {
        const [uploadA, uploadB] = await Promise.all([
            uploadDraftAttachment(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                new File(['concurrent-a'], 'concurrent-a.txt', { type: 'text/plain' }),
            ),
            uploadDraftAttachment(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                new File(['concurrent-b'], 'concurrent-b.txt', { type: 'text/plain' }),
            ),
        ]);

        const draft = await putDraft(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            {
                subject: 'Concurrent uploads',
                to: {
                    value: [{ address: 'bob@test.eigen.is', name: 'Bob' }],
                    text: 'Bob <bob@test.eigen.is>',
                },
                text: 'both',
                html: '<p>both</p>',
            },
            { tempAttachmentIds: [uploadA.tempId, uploadB.tempId] },
        );

        expect(draft.attachments.length).toBe(2);
        const names = draft.attachments.map((a) => a.filename).sort();
        expect(names).toEqual(['concurrent-a.txt', 'concurrent-b.txt']);
    });

    test('file with no explicit MIME type defaults to application/octet-stream', async () => {
        const blob = new Blob(['binary-data']);
        const file = new File([blob], 'unknown.bin');
        const result = await uploadDraftAttachment(ctx.alice.user.sessionToken, ctx.alice.user.id, file);
        expect(result.contentType).toBe('application/octet-stream');
    });

    test('a body-only re-save keeps the attachments', async () => {
        const file = new File(['body-only-bytes'], 'bodyonly.txt', { type: 'text/plain' });
        const uploaded = await uploadDraftAttachment(ctx.alice.user.sessionToken, ctx.alice.user.id, file);

        const first = await putDraft(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            {
                subject: 'Body only',
                to: {
                    value: [{ address: 'bob@test.eigen.is', name: 'Bob' }],
                    text: 'Bob <bob@test.eigen.is>',
                },
                text: 'v1',
                html: '<p>v1</p>',
            },
            { tempAttachmentIds: [uploaded.tempId] },
        );
        expect(first.attachments.length).toBe(1);

        // Body-only save with all attachments kept.
        const second = await putDraft(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            {
                id: first.id,
                subject: 'Body only updated',
                to: first.to,
                text: 'v2',
                html: '<p>v2</p>',
            },
            { keepAttachments: named(first.attachments) },
        );
        expect(second.attachments.length).toBe(1);
        expect(second.attachments[0].filename).toBe('bodyonly.txt');
        expect(second.subject).toBe('Body only updated');

        // Reading the draft should return the latest content
        const getRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/mail/${ctx.alice.user.id}/message/${first.id}`,
        );
        const fetched = await assertJson<{ subject: string; html: string; attachments: unknown[] }>(getRes);
        expect(fetched.html).toContain('v2');
        expect(fetched.attachments.length).toBe(1);
    });

    test('a keep list naming a part that is gone keeps only the parts that are there', async () => {
        const alpha = new File(['alpha-bytes'], 'alpha.txt', { type: 'text/plain' });
        const beta = new File(['beta-bytes'], 'beta.txt', { type: 'text/plain' });
        const upAlpha = await uploadDraftAttachment(ctx.alice.user.sessionToken, ctx.alice.user.id, alpha);
        const upBeta = await uploadDraftAttachment(ctx.alice.user.sessionToken, ctx.alice.user.id, beta);

        const first = await putDraft(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            {
                subject: 'Stale keep list',
                to: {
                    value: [{ address: 'bob@test.eigen.is', name: 'Bob' }],
                    text: 'Bob <bob@test.eigen.is>',
                },
                text: 'v1',
                html: '<p>v1</p>',
            },
            { tempAttachmentIds: [upAlpha.tempId, upBeta.tempId] },
        );
        expect(first.attachments.length).toBe(2);

        const second = await putDraft(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            { id: first.id, subject: 'Stale keep list', to: first.to, text: 'v2', html: '<p>v2</p>' },
            { keepAttachments: [...named(first.attachments.slice(1)), { filename: 'gone.txt', size: 4 }] },
        );
        expect(second.attachments.map((a) => a.filename)).toEqual(['beta.txt']);
    });

    test('a draft that keeps its invite chip keeps the calendar part', async () => {
        const token = ctx.alice.user.sessionToken;
        const ownerId = ctx.alice.user.id;
        const to = { value: [{ address: 'bob@test.eigen.is', name: 'Bob' }], text: 'Bob <bob@test.eigen.is>' };
        const stage = async (name: string, type: string, body: string) =>
            (await uploadDraftAttachment(token, ownerId, new File([body], name, { type }))).tempId;
        const invite = await stage('invite.ics', 'text/calendar', 'BEGIN:VCALENDAR\r\nEND:VCALENDAR');
        const doc = await stage('agenda.txt', 'text/plain', 'agenda-bytes');

        const first = await putDraft(
            token,
            ownerId,
            { subject: 'Invite draft', to, text: 'v1', html: '<p>v1</p>' },
            { tempAttachmentIds: [invite, doc] },
        );
        expect(first.attachments.map((a) => a.filename)).toEqual(['invite.ics', 'agenda.txt']);

        const second = await putDraft(
            token,
            ownerId,
            { id: first.id, subject: 'Invite draft updated', to: first.to, text: 'v1', html: '<p>v1</p>' },
            { keepAttachments: named(first.attachments) },
        );
        expect(second.attachments.map((a) => a.filename)).toEqual(['invite.ics', 'agenda.txt']);
        expect(second.subject).toBe('Invite draft updated');

        const raw = await (await authedRequest(token, `/mail/${ownerId}/message/${first.id}/download`)).text();
        expect(raw).toContain('Invite draft updated');
    });

    test('removing the invite chip drops the calendar part for good', async () => {
        const token = ctx.alice.user.sessionToken;
        const ownerId = ctx.alice.user.id;
        const to = { value: [{ address: 'bob@test.eigen.is', name: 'Bob' }], text: 'Bob <bob@test.eigen.is>' };
        const stage = async (name: string, type: string, body: string) =>
            (await uploadDraftAttachment(token, ownerId, new File([body], name, { type }))).tempId;
        const invite = await stage('meeting.ics', 'text/calendar', 'BEGIN:VCALENDAR\r\nEND:VCALENDAR');
        const doc = await stage('notes.pdf', 'application/pdf', 'notes-bytes');

        const first = await putDraft(
            token,
            ownerId,
            { subject: 'Drop the invite', to, text: 'v1', html: '<p>v1</p>' },
            { tempAttachmentIds: [invite, doc] },
        );
        const listed = await assertJson<{ attachments: Array<{ filename?: string }> }>(
            await authedRequest(token, `/mail/${ownerId}/message/${first.id}`),
        );
        expect(listed.attachments.map((a) => a.filename)).toEqual(['meeting.ics', 'notes.pdf']);

        // The user removes the .ics chip: the keep list names the one survivor.
        const second = await putDraft(
            token,
            ownerId,
            { id: first.id, subject: 'Drop the invite', to: first.to, text: 'v2', html: '<p>v2</p>' },
            { keepAttachments: named(first.attachments.slice(1)) },
        );
        expect(second.attachments.map((a) => a.filename)).toEqual(['notes.pdf']);

        // The next save must not bring the invite back.
        const third = await putDraft(
            token,
            ownerId,
            { id: first.id, subject: 'Drop the invite', to: first.to, text: 'v3', html: '<p>v3</p>' },
            { keepAttachments: named(second.attachments) },
        );
        expect(third.attachments.map((a) => a.filename)).toEqual(['notes.pdf']);

        const fetched = await assertJson<{ attachments: Array<{ filename?: string }> }>(
            await authedRequest(token, `/mail/${ownerId}/message/${first.id}`),
        );
        expect(fetched.attachments.map((a) => a.filename)).toEqual(['notes.pdf']);
    });

    test('a sent message carries an attached invite exactly once', async () => {
        const token = ctx.alice.user.sessionToken;
        const ownerId = ctx.alice.user.id;
        const to = { value: [{ address: 'bob@test.eigen.is', name: 'Bob' }], text: 'Bob <bob@test.eigen.is>' };
        const stage = async (name: string, type: string, body: string) =>
            (await uploadDraftAttachment(token, ownerId, new File([body], name, { type }))).tempId;
        const invite = await stage('ride-along.ics', 'text/calendar', 'BEGIN:VCALENDAR\r\nEND:VCALENDAR');
        const doc = await stage('minutes.txt', 'text/plain', 'minutes-bytes');

        const first = await putDraft(
            token,
            ownerId,
            { subject: 'Invite ride-along', to, text: 'v1', html: '<p>v1</p>' },
            { tempAttachmentIds: [invite, doc] },
        );

        const sendRes = await authedRequest(token, `/mail/${ownerId}/message/send`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                mail: { id: first.id, subject: 'Invite ride-along', to: first.to, text: 'v1', html: '<p>v1</p>' },
            }),
        });
        expect(sendRes.status).toBe(200);

        const sent = await assertJson<{ mailbox: string; attachments: Array<{ filename?: string }> }>(
            await authedRequest(token, `/mail/${ownerId}/message/${first.id}`),
        );
        expect(sent.mailbox).toBe('Sent');
        expect(sent.attachments.map((a) => a.filename)).toEqual(['ride-along.ics', 'minutes.txt']);

        const raw = await (await authedRequest(token, `/mail/${ownerId}/message/${first.id}/download`)).text();
        expect(raw.match(/text\/calendar/gi)?.length).toBe(1);
    });

    test('a save hands every kept part back with its raw index', async () => {
        const token = ctx.alice.user.sessionToken;
        const ownerId = ctx.alice.user.id;
        const stage = async (name: string, type: string) =>
            (await uploadDraftAttachment(token, ownerId, new File([`${name}-bytes`], name, { type }))).tempId;
        const doc = await stage('doc.txt', 'text/plain');
        const invite = await stage('invite.ics', 'text/calendar');
        const report = await stage('report.pdf', 'application/pdf');
        const to = { value: [{ address: 'bob@test.eigen.is', name: 'Bob' }], text: 'Bob <bob@test.eigen.is>' };

        const first = await putDraft(
            token,
            ownerId,
            { subject: 'Index drift', to, text: 'v1', html: '<p>v1</p>' },
            { tempAttachmentIds: [doc, invite, report] },
        );
        expect(first.attachments.map((a) => a.index)).toEqual([0, 1, 2]);

        // Body-only save with every chip kept: the save hands each part back under the number the parser gave it.
        const second = await putDraft(
            token,
            ownerId,
            { id: first.id, subject: 'Index drift', to: first.to, text: 'v2', html: '<p>v2</p>' },
            { keepAttachments: named(first.attachments) },
        );
        expect(second.attachments.map((a) => [a.filename, a.index])).toEqual([
            ['doc.txt', 0],
            ['invite.ics', 1],
            ['report.pdf', 2],
        ]);

        // The user removes doc.txt, so the keep list names the two surviving chips.
        const third = await putDraft(
            token,
            ownerId,
            { id: first.id, subject: 'Index drift', to: first.to, text: 'v3', html: '<p>v3</p>' },
            { keepAttachments: named(first.attachments.slice(1)) },
        );
        expect(third.attachments.map((a) => a.filename)).toEqual(['invite.ics', 'report.pdf']);

        const fetched = await assertJson<{ attachments: Array<{ filename?: string }> }>(
            await authedRequest(token, `/mail/${ownerId}/message/${first.id}`),
        );
        expect(fetched.attachments.map((a) => a.filename)).toEqual(['invite.ics', 'report.pdf']);
    });

    test('send after a body-only save includes attachments', async () => {
        const file = new File(['send-after-save'], 'send-after-save.txt', { type: 'text/plain' });
        const uploaded = await uploadDraftAttachment(ctx.alice.user.sessionToken, ctx.alice.user.id, file);

        const first = await putDraft(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            {
                subject: 'Send after a save',
                to: {
                    value: [{ address: 'bob@test.eigen.is', name: 'Bob' }],
                    text: 'Bob <bob@test.eigen.is>',
                },
                text: 'v1',
                html: '<p>v1</p>',
            },
            { tempAttachmentIds: [uploaded.tempId] },
        );

        // Body-only update
        await putDraft(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            {
                id: first.id,
                subject: 'Send after a save - updated',
                to: first.to,
                text: 'final body',
                html: '<p>final body</p>',
            },
            { keepAttachments: named(first.attachments) },
        );

        // Send — should compose full EML with latest body + attachment
        const sendRes = await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/message/send`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                mail: {
                    id: first.id,
                    subject: 'Send after a save - updated',
                    text: 'final body',
                    html: '<p>final body</p>',
                    to: first.to,
                },
            }),
        });
        expect(sendRes.status).toBe(200);

        const sentList = await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/mailbox/Sent`);
        const sent = await mailboxRows(sentList);
        expect(findOrFail(sent, (m) => m.id === first.id).hasAttachments).toBe(true);
    });

    test('the keep list drops attachments the user removed', async () => {
        const a = new File(['a-bytes'], 'a.txt', { type: 'text/plain' });
        const b = new File(['b-bytes'], 'b.txt', { type: 'text/plain' });
        const uploadA = await uploadDraftAttachment(ctx.alice.user.sessionToken, ctx.alice.user.id, a);
        const uploadB = await uploadDraftAttachment(ctx.alice.user.sessionToken, ctx.alice.user.id, b);

        const first = await putDraft(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            {
                subject: 'Two attachments',
                to: {
                    value: [{ address: 'bob@test.eigen.is', name: 'Bob' }],
                    text: 'Bob <bob@test.eigen.is>',
                },
                text: 'both',
                html: '<p>both</p>',
            },
            { tempAttachmentIds: [uploadA.tempId, uploadB.tempId] },
        );
        expect(first.attachments.length).toBe(2);

        // User removes the second attachment in the UI, then auto-save fires with only the first kept.
        const second = await putDraft(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            {
                id: first.id,
                subject: 'Two attachments',
                to: first.to,
                text: 'both',
                html: '<p>both</p>',
            },
            { keepAttachments: named(first.attachments.slice(0, 1)) },
        );
        expect(second.attachments.length).toBe(1);
        expect(second.attachments[0].filename).toBe('a.txt');

        // Removing all attachments (empty keep list) must also be respected.
        const third = await putDraft(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            {
                id: second.id,
                subject: 'Two attachments',
                to: second.to,
                text: 'none',
                html: '<p>none</p>',
            },
            { keepAttachments: [] },
        );
        expect(third.attachments.length).toBe(0);
    });

    describe('a keep list names parts by filename and size', () => {
        const fields = {
            subject: 'Kept twice',
            to: { value: [{ address: 'bob@test.eigen.is', name: 'Bob' }], text: 'Bob' },
            text: 'x',
            html: '<p>x</p>',
        };
        const stage = async (name: string, body: string) =>
            (
                await uploadDraftAttachment(
                    ctx.alice.user.sessionToken,
                    ctx.alice.user.id,
                    new File([body], name, { type: 'text/plain' }),
                )
            ).tempId;
        const save = (mail: Partial<EmailDraft>, options: Parameters<typeof putDraft>[3]) =>
            putDraft(ctx.alice.user.sessionToken, ctx.alice.user.id, { ...fields, ...mail }, options);

        // A closing save can race an in-flight one, so the same list can reach the server twice.
        test('the same list sent again keeps the same parts', async () => {
            const first = await save(
                {},
                { tempAttachmentIds: [await stage('a.txt', 'aaa'), await stage('b.txt', 'bb')] },
            );
            const keep = named(first.attachments.slice(1));

            const once = await save({ id: first.id }, { keepAttachments: keep });
            expect(once.attachments.map((a) => a.filename)).toEqual(['b.txt']);
            const twice = await save({ id: first.id }, { keepAttachments: keep });
            expect(twice.attachments.map((a) => a.filename)).toEqual(['b.txt']);
        });

        test('two identical files are kept as many times as the list names them', async () => {
            const first = await save(
                {},
                { tempAttachmentIds: [await stage('same.txt', 'same'), await stage('same.txt', 'same')] },
            );
            expect(first.attachments.length).toBe(2);

            const both = await save({ id: first.id }, { keepAttachments: named(first.attachments) });
            expect(both.attachments.length).toBe(2);
            const one = await save({ id: first.id }, { keepAttachments: named(first.attachments.slice(1)) });
            expect(one.attachments.length).toBe(1);
            const again = await save({ id: first.id }, { keepAttachments: named(first.attachments.slice(1)) });
            expect(again.attachments.length).toBe(1);
        });

        test('a part of the same name but another size is another part', async () => {
            const first = await save(
                {},
                { tempAttachmentIds: [await stage('v.txt', 'long one'), await stage('v.txt', 'short')] },
            );
            const kept = await save({ id: first.id }, { keepAttachments: named(first.attachments.slice(1)) });
            expect(kept.attachments.map((a) => a.size)).toEqual([5]);
        });
    });

    // A colleague can add a file to a draft in a team's mailbox while it is open in somebody's composer.
    describe('a send names the parts its composer shows', () => {
        const to = { value: [{ address: 'bob@test.eigen.is', name: 'Bob' }], text: 'Bob <bob@test.eigen.is>' };
        const mail = { subject: 'Shared draft', to, text: 'x', html: '<p>x</p>' };
        const stage = async (name: string, body: string) =>
            (await uploadDraftAttachment(ctx.alice.user.sessionToken, ctx.alice.user.id, new File([body], name)))
                .tempId;
        const save = (options: DraftUpdateOptions, id?: string) =>
            putDraft(ctx.alice.user.sessionToken, ctx.alice.user.id, { ...mail, id }, options);

        // What went out over SMTP and what Sent shows.
        async function send(id: string, keepAttachments?: DraftUpdateOptions['keepAttachments']) {
            const mailed: string[][] = [];
            const smtp = spyOn(mailer, 'trySendMail').mockImplementation(async ({ attachments = [] }) => {
                mailed.push(attachments.map((a) => `${a.filename} ${a.content}`));
                return { sent: true, refused: [] };
            });
            try {
                const path = `/mail/${ctx.alice.user.id}/message/send`;
                await assertJson(await call(ctx.alice.user, 'POST', path, { mail: { ...mail, id }, keepAttachments }));
            } finally {
                smtp.mockRestore();
            }
            const sent = await assertJson<Email>(
                await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/message/${id}`),
            );
            expect(sent.mailbox).toBe('Sent');
            return { mailed, sent: sent.attachments.map((a) => a.filename) };
        }

        test("a colleague's file it never showed goes to nobody", async () => {
            const mine = await save({ tempAttachmentIds: [await stage('mine.txt', 'mine')] });
            const both = await save({ tempAttachmentIds: [await stage('theirs.txt', 'theirs')] }, mine.id);
            expect(both.attachments.length).toBe(2);

            expect(await send(mine.id, named(mine.attachments))).toEqual({
                mailed: [['mine.txt mine']],
                sent: ['mine.txt'],
            });
        });

        test('a file a colleague took off, or a draft they deleted, stops the send before anything is written', async () => {
            const tempAttachmentIds = [await stage('contract.txt', 'signed'), await stage('terms.txt', 'all')];
            const draft = await save({ tempAttachmentIds });
            const body = {
                mail: { ...mail, id: draft.id, text: 'my text' },
                keepAttachments: named(draft.attachments),
            };
            const path = `/mail/${ctx.alice.user.id}/message`;
            const refused = async (names: string) => {
                const sent = await call(ctx.alice.user, 'POST', `${path}/send`, body);
                expect(sent.status).toBe(412);
                expect(await sent.text()).toContain(`this draft no longer has ${names}.`);
            };
            const smtp = spyOn(mailer, 'trySendMail').mockResolvedValue({ sent: true, refused: [] });
            try {
                await save({ keepAttachments: named(draft.attachments.slice(1)) }, draft.id);
                await refused('contract.txt');
                const left = await assertJson<Email>(await call(ctx.alice.user, 'GET', `${path}/${draft.id}`));
                expect(left).toMatchObject({ mailbox: 'Drafts', text: 'x' });

                await assertJson(await call(ctx.alice.user, 'POST', `${path}/delete`, { ids: [draft.id] }));
                await refused('contract.txt, terms.txt');
                expect((await call(ctx.alice.user, 'GET', `${path}/${draft.id}`)).status).toBe(404);
                expect(smtp).not.toHaveBeenCalled();

                // The composer's save answers what is left, and the send that follows it goes.
                const again = await save({ keepAttachments: body.keepAttachments }, draft.id);
                expect(again.attachments).toEqual([]);
            } finally {
                smtp.mockRestore();
            }
            expect(await send(draft.id, [])).toEqual({ mailed: [[]], sent: [] });
        });

        // Send right after attaching: the composer names the file as its upload answered it.
        test.each([
            ['a name with a path in it', 'Q3/Q4 plan.pdf', 'application/pdf', 'bytes'],
            ['a mail', 'note.eml', 'message/rfc822', 'Subject: Hi\nFrom: a@example.com\n\nOne\nTwo é\n'],
            ['a text with no line end', 'notes.txt', 'text/plain', 'one\ntwo\r\nthree'],
            ['an invitation', 'invite.ics', 'text/calendar', 'BEGIN:VCALENDAR\nEND:VCALENDAR\n'],
        ])('%s goes out under what its upload answered', async (_what, name, type, body) => {
            const { user } = ctx.alice;
            const upload = await uploadDraftAttachment(user.sessionToken, user.id, new File([body], name, { type }));
            const draft = await save({ tempAttachmentIds: [upload.tempId] });
            expect(await send(draft.id, [{ filename: upload.filename, size: upload.size }])).toEqual({
                mailed: [[`${upload.filename} ${body}`]],
                sent: [upload.filename],
            });
        });

        test('two files of one name and size both go out', async () => {
            const tempAttachmentIds = [await stage('same.txt', 'one'), await stage('same.txt', 'two')];
            const draft = await save({ tempAttachmentIds });
            expect(await send(draft.id, named(draft.attachments))).toEqual({
                mailed: [['same.txt one', 'same.txt two']],
                sent: ['same.txt', 'same.txt'],
            });
        });
    });

    test('a staged attachment nobody saved is swept a day after its upload', async () => {
        const file = new File(['staged'], 'staged.txt', { type: 'text/plain' });
        const { tempId } = await uploadDraftAttachment(ctx.alice.user.sessionToken, ctx.alice.user.id, file);
        const staged = join(mailRootOf(ctx.alice.user.id), 'draft-attachments', tempId);
        const store = new MaildirStore(await getHome(ctx.alice.user.id));

        await store.cleanupStaleTemps();
        expect(existsSync(staged)).toBe(true);
        expect(existsSync(`${staged}.json`)).toBe(true);

        // The sweep reads a file's change time, which no test can set, so the clock moves instead.
        setSystemTime(new Date(Date.now() + 25 * 60 * 60 * 1000));
        try {
            await store.cleanupStaleTemps();
        } finally {
            setSystemTime();
        }
        expect(existsSync(staged)).toBe(false);
        expect(existsSync(`${staged}.json`)).toBe(false);
    });

    test.each(['an upload', 'a Drive file'])('%s staged on a full disk fails and leaves no file', async (from) => {
        const { sessionToken, id: ownerId } = ctx.alice.user;
        const route = `/mail/${ownerId}/message/draft`;
        const file = new File([new Uint8Array(6 * 1024 * 1024)], 'too-big.bin');
        let stage: () => Promise<Response>;
        if (from === 'an upload') {
            const body = new FormData();
            body.append('file', file);
            stage = () => authedRequest(sessionToken, `${route}/attachment`, { method: 'POST', body });
        } else {
            const mountId = await firstMountId(sessionToken, ownerId);
            const root = await driveGet(sessionToken, ownerId, mountId, 'root');
            const { id } = await driveUpload(sessionToken, ownerId, mountId, root.id, file);
            const source = { sourceOwnerId: ownerId, sourceMountId: mountId, sourcePathId: id };
            stage = () => sendJson(sessionToken, 'POST', `${route}/attachment-from-drive`, source);
        }
        // The first staged file makes the folder.
        await uploadDraftAttachment(sessionToken, ownerId, new File(['fits'], 'fits.txt'));
        const dir = join(mailRootOf(ownerId), 'draft-attachments');
        const before = readdirSync(dir).sort();

        expect((await whileDiskFull(4 * 1024 * 1024, stage)).status).toBe(500);
        expect(readdirSync(dir).sort()).toEqual(before);
    });

    test('a read hands back the threading headers the next save needs', async () => {
        const token = ctx.alice.user.sessionToken;
        const ownerId = ctx.alice.user.id;
        const to = { value: [{ address: 'bob@test.eigen.is', name: 'Bob' }], text: 'Bob <bob@test.eigen.is>' };
        const first = await putDraft(token, ownerId, {
            subject: 'Threaded reply',
            to,
            text: 'v1',
            html: '<p>v1</p>',
            inReplyTo: '<parent@x.com>',
            references: ['<r1@x.com>'],
        });

        const read = await assertJson<EmailDraft>(await authedRequest(token, `/mail/${ownerId}/message/${first.id}`));
        await putDraft(token, ownerId, {
            id: first.id,
            subject: 'Threaded reply',
            to,
            text: 'v2',
            html: '<p>v2</p>',
            inReplyTo: read.inReplyTo,
            references: read.references,
        });

        const raw = await (await authedRequest(token, `/mail/${ownerId}/message/${first.id}/download`)).text();
        expect(raw).toMatch(/In-Reply-To:\s*<parent@x\.com>/i);
        expect(raw).toContain('<r1@x.com>');
        expect(raw).toContain('v2');
    });
});
