import { afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { MAILBOX_INBOX } from '@workspace/lib/constants/mailboxes';
import type { AttachmentReference } from '@workspace/lib/types/drive-reference';
import type { AddressObject, EmailDraft, SentMailResult } from '@workspace/lib/types/mail';
import MailComposer from 'nodemailer/lib/mail-composer';
import { updateServerConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home';
import { parseMail } from '../../lib/mail/mail-parser';
import * as mailer from '../../lib/mailer/mailer';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { cleanMailInProcess, fileNameOf, makeEml } from '../mail-test-helpers';
import type { TestContext } from '../setup';
import { assertJson, authedRequest, eventually, findOrFail, getTestContext, present } from '../setup';

cleanMailInProcess();

let ctx: TestContext;
let sent: mailer.OutboundMail[] = [];
let spy: ReturnType<typeof spyOn> | undefined;

beforeAll(async () => {
    ctx = await getTestContext();
});

// Capture every OutboundMail the send hands the mailer; `answer` is what the server made of each copy.
const SENT: mailer.SendOutcome = { sent: true, refused: [] };
const NOT_SENT: mailer.SendOutcome = { sent: false, refused: [] };
const startCapture = (answer: (m: mailer.OutboundMail) => mailer.SendOutcome = () => SENT) => {
    sent = [];
    spy = spyOn(mailer, 'trySendMail').mockImplementation(async (m) => {
        sent.push(m);
        return answer(m);
    });
};
afterEach(() => spy?.mockRestore());

function addr(list: string): AddressObject {
    const value = list
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((address) => ({ address, name: '' }));
    return { value, text: list };
}

function makeRef(id: string): AttachmentReference {
    return {
        type: 'reference',
        ownerId: ctx.alice.user.id,
        mountId: 'default',
        id,
        name: 'Release Notes.eigendoc',
        driveType: 'doc',
        mimeType: 'application/eigendoc',
    };
}

async function uploadAttachment(bytes: number): Promise<string> {
    const form = new FormData();
    form.append('file', new File(['a'.repeat(bytes)], 'deck.pdf', { type: 'application/pdf' }));
    const res = await authedRequest(
        ctx.alice.user.sessionToken,
        `/mail/${ctx.alice.user.id}/message/draft/attachment`,
        {
            method: 'POST',
            body: form,
        },
    );
    return (await assertJson<{ tempId: string }>(res)).tempId;
}

async function sendMailBody(mail: Record<string, unknown>): Promise<Response> {
    return authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/message/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mail }),
    });
}

// PUT a draft carrying a doc reference, then POST send. The send body is the same mail plus the saved
// id — never the PUT response — so the assertions never depend on the EML round-trip's field order.
async function sendDraftWithRef(
    to: string,
    opts: {
        cc?: string;
        bcc?: string;
        refs?: AttachmentReference[];
        inReplyTo?: string;
        references?: string | string[];
        tempAttachmentIds?: string[];
    } = {},
): Promise<{ draft: EmailDraft; res: Response }> {
    const mail = {
        subject: 'Ref send',
        to: addr(to),
        text: 'see attached doc',
        html: '<p>see attached doc</p>',
        driveReferences: opts.refs ?? [makeRef('doc-send')],
        ...(opts.cc ? { cc: addr(opts.cc) } : {}),
        ...(opts.bcc ? { bcc: addr(opts.bcc) } : {}),
        ...(opts.inReplyTo ? { inReplyTo: opts.inReplyTo } : {}),
        ...(opts.references ? { references: opts.references } : {}),
    };

    const putRes = await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/message/draft`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mail, tempAttachmentIds: opts.tempAttachmentIds }),
    });
    const draft = await assertJson<EmailDraft>(putRes);

    const res = await sendMailBody({ ...mail, id: draft.id });
    return { draft, res };
}

const addresses = (list?: { address: string }[]) => (list ?? []).map((a) => a.address).sort();

describe('Mail — per-recipient send copies', () => {
    restoreEnvAfterEach(['MAIL_ENABLED']);

    test('mixed recipients produce one internal copy plus one personalised copy per external', async () => {
        startCapture();
        const { draft, res } = await sendDraftWithRef('bob@test.eigen.is, ext1@x.com', { cc: 'ext2@y.com' });
        expect(res.status).toBe(200);

        expect(sent.length).toBe(3);
        const expectedId = `<${draft.id}@test.eigen.is>`;
        for (const m of sent) {
            expect(addresses(m.to)).toEqual(['bob@test.eigen.is', 'ext1@x.com']);
            expect(addresses(m.cc)).toEqual(['ext2@y.com']);
            expect(m.messageId).toBe(expectedId);
            expect(m.bcc).toBeUndefined();
            expect(m.from?.address).toBe(ctx.alice.user.email);
        }

        const internal = findOrFail(sent, (m) => m.envelope?.to.includes('bob@test.eigen.is') === true);
        const ext1 = findOrFail(sent, (m) => m.envelope?.to.includes('ext1@x.com') === true);
        const ext2 = findOrFail(sent, (m) => m.envelope?.to.includes('ext2@y.com') === true);

        expect(internal.envelope?.to).toEqual(['bob@test.eigen.is']);
        expect(internal.html).not.toContain('email=');
        expect(internal.text).not.toContain('email=');

        expect(ext1.envelope?.to).toEqual(['ext1@x.com']);
        expect(ext1.html).toContain('email=ext1%40x.com');
        expect(ext1.text).toContain('email=ext1%40x.com');
        expect(ext1.html).not.toContain('ext2%40y.com');

        expect(ext2.envelope?.to).toEqual(['ext2@y.com']);
        expect(ext2.html).toContain('email=ext2%40y.com');
        expect(ext2.text).toContain('email=ext2%40y.com');

        // The envelope + pinned Message-ID must land on the final nodemailer options; hosting mail, Alice sends as herself.
        const options = mailer.buildMailOptions(ext1);
        expect(options.envelope).toEqual({ from: ctx.alice.user.email, to: ['ext1@x.com'] });
        expect(options.messageId).toBe(expectedId);
    });

    test('two spellings of one guest are one recipient with one copy', async () => {
        startCapture();
        const { res } = await sendDraftWithRef('zoe@xn--mnchen-3ya.de', { cc: 'Zoe@münchen.de' });
        expect(res.status).toBe(200);
        expect(sent.map((m) => m.envelope?.to)).toEqual([['zoe@münchen.de']]);
        expect(sent[0].cc ?? []).toEqual([]);
        expect(sent[0].html).toContain(`email=${encodeURIComponent('zoe@münchen.de')}`);
    });

    test("a member on a sign-in provider's domain gets the members' copy, not a guest's", async () => {
        const domain = `sso-${crypto.randomUUID()}.com`;
        await updateServerConfig({ memberDomains: { [domain]: true } });
        const member = `jan@${domain}`;
        startCapture();
        const { res } = await sendDraftWithRef(`bob@test.eigen.is, ${member}, ext1@x.com`);
        expect(res.status).toBe(200);
        const members = sent.find((m) => m.envelope?.to.includes('bob@test.eigen.is'));
        expect(members?.envelope?.to).toEqual(['bob@test.eigen.is', member]);
        expect(members?.html).not.toContain('email=');
        expect(sent.some((m) => m.html?.includes(encodeURIComponent(member)))).toBe(false);
        expect(sent.filter((m) => m.envelope?.to.includes(member))).toHaveLength(1);
    });

    test('a server without hosted mail refuses the send, and nothing goes out', async () => {
        startCapture();
        process.env['MAIL_ENABLED'] = '0';
        const res = await sendMailBody({ subject: 'Mail off', to: addr('bob@test.eigen.is'), text: 'hi' });
        expect(res.status).toBe(403);
        expect(await res.text()).toBe('Mail is turned off on this server');
        expect(sent.length).toBe(0);
    });

    test('the Sent EML stays bare — no per-recipient email prefill baked into it', async () => {
        startCapture();
        const { draft, res } = await sendDraftWithRef('bob@test.eigen.is, ext1@x.com');
        expect(res.status).toBe(200);

        const getRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/mail/${ctx.alice.user.id}/message/${draft.id}`,
        );
        const stored = await assertJson<EmailDraft>(getRes);
        expect(String(stored.html)).toContain('doc-send');
        expect(String(stored.html)).not.toContain('email=');
    });

    test('internal-only mail with refs sends exactly once, with no envelope', async () => {
        startCapture();
        const { res } = await sendDraftWithRef('bob@test.eigen.is');
        expect(res.status).toBe(200);
        expect(sent.length).toBe(1);
        expect(sent[0].envelope).toBeUndefined();
        expect(sent[0].html).not.toContain('email=');
        expect(sent[0].text).toContain('doc-send');
    });

    test('mail without refs sends exactly once, with no envelope', async () => {
        startCapture();
        const { res } = await sendDraftWithRef('ext1@x.com', { refs: [] });
        expect(res.status).toBe(200);
        expect(sent.length).toBe(1);
        expect(sent[0].envelope).toBeUndefined();
    });

    test('a small attachment stays inside the personalisation budget', async () => {
        startCapture();
        const tempId = await uploadAttachment(1024);
        const { res } = await sendDraftWithRef('ext1@x.com, ext2@y.com', { tempAttachmentIds: [tempId] });
        expect(res.status).toBe(200);

        expect(sent.map((m) => [m.envelope?.to, m.attachments?.length]).sort()).toEqual([
            [['ext1@x.com'], 1],
            [['ext2@y.com'], 1],
        ]);
        expect(findOrFail(sent, (m) => m.envelope?.to[0] === 'ext1@x.com').html).toContain('email=ext1%40x.com');
        expect(findOrFail(sent, (m) => m.envelope?.to[0] === 'ext2@y.com').html).toContain('email=ext2%40y.com');
    });

    test('past the personalisation byte budget every recipient gets one bare-link copy', async () => {
        startCapture();
        // 50 externals x 512 KB of attachment = 25 MB of fan-out, past the 20 MB budget.
        const tempId = await uploadAttachment(512 * 1024);
        const to = Array.from({ length: 50 }, (_, i) => `bulk${i}@x.com`).join(', ');
        const { res } = await sendDraftWithRef(to, { tempAttachmentIds: [tempId] });
        expect(res.status).toBe(200);

        expect(sent.length).toBe(1);
        expect(sent[0].envelope).toBeUndefined();
        expect(sent[0].to.length).toBe(50);
        expect(sent[0].html).not.toContain('email=');
        expect(sent[0].text).not.toContain('email=');
        expect(sent[0].text).toContain('doc-send');
    });

    test('a bcc external gets a personalised copy whose envelope and headers hide the bcc', async () => {
        startCapture();
        const { res } = await sendDraftWithRef('bob@test.eigen.is', { bcc: 'bcc-ext@z.com' });
        expect(res.status).toBe(200);
        expect(sent.length).toBe(2);

        const bccCopy = findOrFail(sent, (m) => m.envelope?.to.includes('bcc-ext@z.com') === true);
        expect(bccCopy.envelope?.to).toEqual(['bcc-ext@z.com']);
        expect(bccCopy.html).toContain('email=bcc-ext%40z.com');
        expect(bccCopy.bcc).toBeUndefined();
        expect(addresses(bccCopy.to)).not.toContain('bcc-ext@z.com');
        expect(addresses(bccCopy.cc)).not.toContain('bcc-ext@z.com');

        const options = mailer.buildMailOptions(bccCopy);
        expect('bcc' in options).toBe(false);
    });

    test('partial delivery failure still sends, reports failedRecipients, moves to Sent', async () => {
        startCapture((m) => (m.envelope?.to.includes('ext1@x.com') ? NOT_SENT : SENT));
        const { draft, res } = await sendDraftWithRef('bob@test.eigen.is, ext1@x.com', { cc: 'ext2@y.com' });
        const body = await assertJson<SentMailResult>(res);
        expect(body.failedRecipients).toEqual(['ext1@x.com']);

        const getRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/mail/${ctx.alice.user.id}/message/${draft.id}`,
        );
        const stored = await assertJson<EmailDraft>(getRes);
        expect(stored.isDraft).toBe(false);
    });

    test('a recipient refused in a shared envelope is listed as failed and the send still counts as sent', async () => {
        const refusesBbo = (m: mailer.OutboundMail) => ({
            sent: true,
            refused: (m.envelope?.to ?? [...m.to, ...(m.cc ?? [])].map((a) => a.address)).filter((a) =>
                a.startsWith('bbo@'),
            ),
        });
        startCapture(refusesBbo);
        for (const cc of [undefined, 'ext1@x.com']) {
            const { draft, res } = await sendDraftWithRef('bob@test.eigen.is, bbo@test.eigen.is', { cc });
            expect((await assertJson<SentMailResult>(res)).failedRecipients).toEqual(['bbo@test.eigen.is']);
            const stored = await assertJson<EmailDraft>(
                await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/message/${draft.id}`),
            );
            expect(stored.isDraft).toBe(false);
        }
        // One send to everyone first, then the members' copy beside the guest's own.
        expect(sent.map((m) => m.envelope?.to)).toEqual([
            undefined,
            ['bob@test.eigen.is', 'bbo@test.eigen.is'],
            ['ext1@x.com'],
        ]);
    });

    test('total delivery failure keeps the draft in Drafts and 500s', async () => {
        startCapture(() => NOT_SENT);
        const { draft, res } = await sendDraftWithRef('bob@test.eigen.is, ext1@x.com');
        expect(res.status).toBe(500);

        const getRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/mail/${ctx.alice.user.id}/message/${draft.id}`,
        );
        const stored = await assertJson<EmailDraft>(getRes);
        expect(stored.isDraft).toBe(true);
    });

    // Postfix refuses an unknown name on our domain at RCPT, so a typo leaves a send nobody takes.
    describe('every recipient refused', () => {
        const refusesAll = (m: mailer.OutboundMail) => ({
            sent: false,
            refused: m.envelope?.to ?? [...m.to, ...(m.cc ?? [])].map((a) => a.address),
        });

        const expectRefusal = async (draft: EmailDraft, res: Response, named: string) => {
            expect(res.status).toBe(400);
            expect(await res.text()).toBe(`Delivery to ${named} failed`);
            const stored = await assertJson<EmailDraft>(
                await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/message/${draft.id}`),
            );
            expect(stored.isDraft).toBe(true);
        };

        test('in one envelope names them and keeps the draft in Drafts', async () => {
            startCapture(refusesAll);
            const { draft, res } = await sendDraftWithRef('alcie@test.eigen.is', { refs: [] });
            await expectRefusal(draft, res, 'alcie@test.eigen.is');
        });

        test("in every guest's own copy names them all and keeps the draft in Drafts", async () => {
            startCapture(refusesAll);
            const { draft, res } = await sendDraftWithRef('alcie@test.eigen.is, ext1@x.com');
            expect(sent).toHaveLength(2);
            await expectRefusal(draft, res, 'alcie@test.eigen.is, ext1@x.com');
        });

        test('beside a copy the server never took is a failure of ours, not a refusal', async () => {
            startCapture((m) => (m.envelope?.to.includes('ext1@x.com') ? NOT_SENT : refusesAll(m)));
            const { res } = await sendDraftWithRef('alcie@test.eigen.is, ext1@x.com');
            expect(res.status).toBe(500);
        });
    });

    // Bounded at the schema (maxItems) on both the draft PUT and the send POST, so the TypeBox
    // violation surfaces as a 422 before the handler renders a pill per reference.
    test('too many drive references is rejected with 422, before any save or send', async () => {
        startCapture();
        const driveReferences = Array.from({ length: 21 }, (_, i) => makeRef(`doc-${i}`));
        const mail = { subject: 'Too many refs', to: addr('bob@test.eigen.is'), text: 'hi', driveReferences };

        const putRes = await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/message/draft`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mail }),
        });
        expect(putRes.status).toBe(422);
        expect((await sendMailBody(mail)).status).toBe(422);
        expect(sent.length).toBe(0);
    });

    test('too many recipients is rejected with 400', async () => {
        startCapture();
        const many = Array.from({ length: 101 }, (_, i) => `r${i}@x.com`).join(', ');
        const { res } = await sendDraftWithRef(many);
        expect(res.status).toBe(400);
    });

    test('threading headers survive the save', async () => {
        startCapture();
        const { draft, res } = await sendDraftWithRef('ext1@x.com', {
            inReplyTo: '<parent@x.com>',
            references: ['<r1@x.com>'],
        });
        expect(res.status).toBe(200);

        expect(sent.length).toBe(1);
        expect(sent[0].inReplyTo).toBe('<parent@x.com>');
        expect([sent[0].references].flat()).toEqual(['<r1@x.com>']);

        const rawRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/mail/${ctx.alice.user.id}/message/${draft.id}/download`,
        );
        const raw = await rawRes.text();
        expect(raw).toMatch(/In-Reply-To/i);
    });

    test('an RFC 2822 group in To is flattened into the delivered recipients on the send path', async () => {
        startCapture();
        const groupTo: AddressObject = {
            value: [
                {
                    name: 'Team',
                    group: [
                        { name: 'Alpha', address: 'alpha@x.com' },
                        { name: 'Beta', address: 'beta@x.com' },
                    ],
                },
            ],
            text: 'Team: alpha@x.com, beta@x.com;',
        };
        const res = await sendMailBody({ subject: 'Group send', to: groupTo, text: 'hi team', html: '<p>hi team</p>' });
        expect(res.status).toBe(200);
        expect(sent.length).toBe(1);
        expect(addresses(sent[0].to)).toEqual(['alpha@x.com', 'beta@x.com']);
    });

    // No prior PUT, so the wire header and the Sent EML are minted in one shot — the path that used
    // to hand them two different ids.
    test('an id-less send pins the wire Message-ID to the Sent EML header', async () => {
        startCapture();
        const res = await sendMailBody({
            subject: 'No prior save',
            to: addr('ext1@x.com'),
            text: 'hi',
            html: '<p>hi</p>',
        });
        expect(res.status).toBe(200);
        const result = await assertJson<SentMailResult>(res);

        expect(sent.length).toBe(1);
        const wireId = sent[0].messageId;
        expect(wireId).toBe(`<${result.id}@test.eigen.is>`);

        const rawRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/mail/${ctx.alice.user.id}/message/${result.id}/download`,
        );
        const raw = await rawRes.text();
        const headerId = raw.match(/^Message-ID:\s*(<[^>]+>)/im)?.[1];
        expect(headerId).toBe(wireId);
    });

    test('an empty-string draft id does not mint a <@domain> Message-ID', async () => {
        startCapture();
        const res = await sendMailBody({
            id: '',
            subject: 'Empty id',
            to: addr('ext1@x.com'),
            text: 'hi',
            html: '<p>hi</p>',
        });
        expect(res.status).toBe(200);
        expect(sent.length).toBe(1);
        expect(sent[0].messageId).not.toBe('<@test.eigen.is>');
        expect(sent[0].messageId).toMatch(/^<.+@test\.eigen\.is>$/);
    });

    test('a ref-only send with empty subject and body is allowed and carries the pills', async () => {
        startCapture();
        const res = await sendMailBody({
            subject: '',
            to: addr('bob@test.eigen.is'),
            text: '',
            html: '',
            driveReferences: [makeRef('doc-refonly')],
        });
        expect(res.status).toBe(200);
        expect(sent.length).toBe(1);
        expect(sent[0].text).toContain('Release Notes');
        expect(String(sent[0].html)).toContain('doc-refonly');
    });

    test('a truly empty send (no subject, body, or refs) is rejected with 400', async () => {
        startCapture();
        const res = await sendMailBody({ subject: '', to: addr('bob@test.eigen.is'), text: '', html: '' });
        expect(res.status).toBe(400);
        expect(sent.length).toBe(0);
    });

    test('a send with no recipients is rejected with 400', async () => {
        startCapture();
        const res = await sendMailBody({
            subject: 'Nobody',
            to: { value: [], text: '' },
            text: 'hi',
            html: '<p>hi</p>',
        });
        expect(res.status).toBe(400);
        expect(sent.length).toBe(0);
    });

    test('an empty-subject send with a body goes out with an empty Subject, not a placeholder', async () => {
        startCapture();
        const res = await sendMailBody({
            subject: '',
            to: addr('ext1@x.com'),
            text: 'has a body',
            html: '<p>has a body</p>',
        });
        expect(res.status).toBe(200);
        expect(sent.length).toBe(1);
        expect(sent[0].subject).toBe('');
    });

    // The composer sends `undefined` for a cleared recipient field.
    test('clearing Cc on a saved draft drops it from the reloaded draft and the sent copies', async () => {
        startCapture();
        const put = (mail: Record<string, unknown>) =>
            authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/message/draft`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ mail }),
            });

        // 1. Save a draft addressed To + Cc.
        const first = await assertJson<EmailDraft>(
            await put({
                subject: 'Clear cc',
                to: addr('to@x.com'),
                cc: addr('bob@x.com'),
                text: 'hi',
                html: '<p>hi</p>',
            }),
        );
        expect(first.cc?.value.map((a) => a.address)).toEqual(['bob@x.com']);

        // 2. Save again with Cc cleared (omitted → undefined).
        const cleared = await assertJson<EmailDraft>(
            await put({ id: first.id, subject: 'Clear cc', to: addr('to@x.com'), text: 'hi', html: '<p>hi</p>' }),
        );
        expect(cleared.cc?.value ?? []).toEqual([]);

        // 3. Reloading the draft still shows no Cc.
        const reloaded = await assertJson<EmailDraft>(
            await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/message/${first.id}`),
        );
        expect(reloaded.cc?.value ?? []).toEqual([]);

        // 4. Sending the cleared draft must not deliver to the removed Cc recipient.
        const res = await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/message/send`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                mail: { id: first.id, subject: 'Clear cc', to: addr('to@x.com'), text: 'hi', html: '<p>hi</p>' },
            }),
        });
        expect(res.status).toBe(200);
        expect(sent.length).toBe(1);
        expect(sent[0].cc).toBeUndefined();
        expect(addresses(sent[0].to)).toEqual(['to@x.com']);
    });

    // A draft's file holds its references in a comment. What leaves is drawn afresh from the clean html, so a marker or a
    // second set of pills would show in every copy.
    describe('what the mailer receives from a draft with links', () => {
        const expectOneFreshSetOfPills = (mail: mailer.OutboundMail) => {
            expect(mail.html).not.toContain('eigen-refs');
            expect(mail.html?.match(/Open Release Notes/g)?.length).toBe(1);
            expect(mail.text.match(/Release Notes: /g)?.length).toBe(1);
        };

        test('carries no marker in the internal path', async () => {
            startCapture();
            const { res } = await sendDraftWithRef(ctx.alice.user.email);
            expect(res.status).toBe(200);
            expect(sent.length).toBe(1);
            expectOneFreshSetOfPills(sent[0]);
        });

        test('carries no marker in the personalised external path', async () => {
            startCapture();
            const { res } = await sendDraftWithRef('ext1@x.com,ext2@x.com');
            expect(res.status).toBe(200);
            expect(sent.length).toBe(2);
            for (const copy of sent) {
                expectOneFreshSetOfPills(copy);
                expect(copy.html).toContain(`email=${encodeURIComponent(copy.envelope?.to[0] ?? '')}`);
            }
        });

        test('the Sent copy keeps the comment and the Bcc, and reads with its pills', async () => {
            startCapture();
            const { draft, res } = await sendDraftWithRef('ext1@x.com', { bcc: 'hidden@x.com' });
            expect(res.status).toBe(200);
            expect(addresses(sent[0].bcc)).toEqual([]);
            expect(sent[0].envelope?.to).toEqual(['ext1@x.com']);

            const base = `/mail/${ctx.alice.user.id}/message/${draft.id}`;
            const raw = await (await authedRequest(ctx.alice.user.sessionToken, `${base}/download`)).text();
            expect(raw).toContain('eigen-refs');
            expect(raw).toMatch(/^Bcc:.*hidden@x\.com/im);

            const read = await assertJson<EmailDraft>(await authedRequest(ctx.alice.user.sessionToken, base));
            expect(read.mailbox).toBe('Sent');
            expect(read.html).toContain('Open Release Notes');
            expect(read.html).not.toContain('eigen-refs');
            expect(read.driveReferences).toBeUndefined();
        });
    });

    // A part's bytes as JSON are about 3.5 times their size, and the browser's query cache keeps the answer.
    test("a save's and a send's answer name the part's size and carry none of its bytes", async () => {
        startCapture();
        const partBytes = 64 * 1024;
        const tempId = await uploadAttachment(partBytes);
        const mail = { subject: 'Heavy part', to: addr('to@x.com'), text: 'hi', html: '<p>hi</p>' };

        const saveBody = await (
            await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/message/draft`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ mail, tempAttachmentIds: [tempId] }),
            })
        ).text();
        const saved: EmailDraft = JSON.parse(saveBody);
        expect(saved.attachments.map((a) => a.size)).toEqual([partBytes]);
        expect(saveBody.length).toBeLessThan(partBytes);

        const sendBody = await (await sendMailBody({ ...mail, id: saved.id })).text();
        const answer: SentMailResult = JSON.parse(sendBody);
        expect(answer.attachments.map((a) => a.size)).toEqual([partBytes]);
        expect(sendBody.length).toBeLessThan(partBytes);

        expect(sent.length).toBe(1);
        expect(sent[0].attachments?.map((a) => Buffer.byteLength(a.content))).toEqual([partBytes]);
    });

    test('a draft that names another member in From is saved and sent from its own account', async () => {
        startCapture();
        const mail = { subject: 'Spoofed From', to: addr('ext1@x.com'), text: 'hi', from: addr(ctx.bob.user.email) };
        const draft = await assertJson<EmailDraft>(
            await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/message/draft`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ mail }),
            }),
        );
        expect(present(draft.from, 'the saved From').value.map((a) => a.address)).toEqual([ctx.alice.user.email]);

        expect((await sendMailBody({ ...mail, id: draft.id })).status).toBe(200);
        expect(sent.map((m) => present(m.from, 'the sent From').address)).toEqual([ctx.alice.user.email]);
    });

    test('a replayed send answers 409 and mails nothing', async () => {
        startCapture();
        const { draft, res } = await sendDraftWithRef('to@x.com', { refs: [] });
        expect(res.status).toBe(200);
        expect(sent.length).toBe(1);

        const replay = await sendMailBody({ id: draft.id, subject: 'Ref send', to: addr('to@x.com'), text: 'again' });

        expect(replay.status).toBe(409);
        expect(sent.length).toBe(1);
    });

    test('a send carries an attached message as a part, and nothing of it in the body', async () => {
        startCapture();
        const inner = 'From: inner@b.c\r\nBcc: secret@b.c\r\nSubject: Inner\r\n\r\nThe inner words\r\n';
        const form = new FormData();
        form.append('file', new File([inner], 'kept.eml', { type: 'message/rfc822' }));
        const uploaded = await assertJson<{ tempId: string }>(
            await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/message/draft/attachment`, {
                method: 'POST',
                body: form,
            }),
        );
        const { res } = await sendDraftWithRef('to@x.com', { refs: [], tempAttachmentIds: [uploaded.tempId] });
        expect(res.status).toBe(200);

        const wire = await new Promise<Buffer>((resolve, reject) => {
            new MailComposer(sent[0]).compile().build((err, message) => (err ? reject(err) : resolve(message)));
        });
        const received = parseMail(wire);
        expect(received.attachments.map((a) => [a.contentType, Buffer.from(a.content).toString()])).toEqual([
            ['message/rfc822', inner],
        ]);
        expect(received.text).not.toContain('secret@b.c');
        expect(received.html).not.toContain('secret@b.c');
    });

    // IMAP clients read the reply mark off the original's filename (`R`, \Answered); the app off its row.
    describe('a reply', () => {
        const deliverOriginal = async (subject: string): Promise<string> => {
            const home = await getHome(ctx.alice.user.id);
            const id = await home.mail.mailboxDeliver(
                Buffer.from(makeEml(subject, { from: 'bob@x.com', to: ctx.alice.user.email })),
            );
            // A delivery's sync can coalesce with a watcher's and miss the file, so a read drives another.
            await eventually(async () => {
                await home.mail.mailboxGet(MAILBOX_INBOX);
                return home.mail.messageGetSummary(id);
            }, `${subject} indexed`);
            return id;
        };
        const reply = { subject: 'RE: question', to: addr('bob@x.com'), text: 'answer', html: '<p>answer</p>' };
        const sendReply = (repliedToId: string) => sendMailBody({ ...reply, repliedToId });

        test('marks the message it answers as replied once it is sent', async () => {
            startCapture();
            const originalId = await deliverOriginal('Question');
            expect((await sendReply(originalId)).status).toBe(200);

            const original = (await getHome(ctx.alice.user.id)).mail.messageGetSummary(originalId);
            expect(original?.isReplied).toBe(true);
            expect(fileNameOf(ctx.alice.user.id, MAILBOX_INBOX, originalId)).toMatch(/:2,[A-Z]*R/);
        });

        test('that fails to send leaves the message it answers unmarked', async () => {
            startCapture(() => NOT_SENT);
            const originalId = await deliverOriginal('Unanswered');
            expect((await sendReply(originalId)).status).toBe(500);

            expect((await getHome(ctx.alice.user.id)).mail.messageGetSummary(originalId)?.isReplied).toBe(false);
        });

        test('saved as a draft and sent later marks the message it answers as replied', async () => {
            startCapture();
            const originalId = await deliverOriginal('Later');
            const draft = await assertJson<EmailDraft>(
                await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/message/draft`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ mail: { ...reply, repliedToId: originalId } }),
                }),
            );

            // Reopened from Drafts, the composer sends what the draft's read gave it.
            const reopened = await assertJson<EmailDraft>(
                await authedRequest(ctx.alice.user.sessionToken, `/mail/${ctx.alice.user.id}/message/${draft.id}`),
            );
            expect(reopened.repliedToId).toBe(originalId);
            const res = await sendMailBody({ ...reply, id: draft.id, repliedToId: reopened.repliedToId });
            expect(res.status).toBe(200);
            expect((await getHome(ctx.alice.user.id)).mail.messageGetSummary(originalId)?.isReplied).toBe(true);
        });

        test('naming a message that does not exist sends all the same and marks nothing', async () => {
            startCapture();
            const res = await sendReply('no-such-message');
            expect(res.status).toBe(200);
            expect(sent.length).toBe(1);
        });
    });
});
