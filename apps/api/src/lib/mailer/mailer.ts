// Sends the email Eigen itself sends, such as share notices, invites, sign-in codes and mail from the mail app, through
// the bundled Postfix when this server hosts mail, else through the operator's SMTP relay; in demo mode, or in dev
// without a mail host, it only logs. sendMail answers whether the server took the message for anyone; trySendMail also
// names the recipients it refused. It writes the From header: a person on the mail domain sends as themselves, anyone
// else "via" the organization. composeRfc822 builds the same bytes unsent.

import { DEFAULT_RELAY_PORT, defaultSenderAddress } from '@workspace/lib/constants/mail';
import type { ImipMethod } from '@workspace/lib/types/calendar';
import { ICS_MIME } from '@workspace/lib/types/file-kinds';
import type { ServerSettings } from '@workspace/lib/types/settings';
import { cleanAddress, validateEmailAddress } from '@workspace/lib/validation';
import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer';
import type Mail from 'nodemailer/lib/mailer';
import { getRelayHost, isDemo, isMailEnabled, isProduction } from '../config/env';
import { getMailDomain, getOrgName, isInternalAddress } from '../config/server-config';
import { getServerSettings } from '../config/server-settings';
import { ApiError } from '../core/errors';

type OutboundAddress = {
    name: string;
    address: string;
};

type SenderFields = Partial<Pick<ServerSettings['mail'], 'senderName' | 'senderAddress'>>;

type OutboundAttachment = {
    filename: string;
    content: Buffer | string;
    contentType?: string;
    contentDisposition?: 'attachment';
};

export type OutboundICalEvent = {
    method: ImipMethod;
    content: string;
};

export type OutboundMail = {
    // The person the mail is from; absent, it is the system's own. The mailer decides what the headers say.
    from?: OutboundAddress;
    to: OutboundAddress[];
    cc?: OutboundAddress[];
    bcc?: OutboundAddress[];
    subject: string;
    text: string;
    html?: string;
    attachments?: OutboundAttachment[];
    icalEvent?: OutboundICalEvent;
    messageId?: string;
    inReplyTo?: string;
    references?: string | string[];
    // Recipients of this copy alone; the envelope sender follows the resolved From.
    envelope?: { to: string[] };
    // An away reply: an empty envelope sender and the RFC 3834 headers, so no bounce or other program answers it.
    autoReply?: true;
};

// Whether the server took the message for anyone, and the recipients it refused; unsent, only those refused for good.
export type SendOutcome = { sent: boolean; refused: string[] };

// nodemailer waits two minutes for a server whose firewall drops packets. This also bounds the greeting and STARTTLS,
// which a server may hold back for a while.
const CONNECTION_TIMEOUT_MS = 30_000;

export function systemSender(): OutboundAddress {
    const { senderName, senderAddress } = getServerSettings().mail;
    return { name: senderName || getOrgName(), address: senderAddress || defaultSenderAddress(getMailDomain()) };
}

// Stored only when it differs from what an empty field derives, so a later rename or domain still carries through.
export function storedSender(sender: SenderFields, orgName: string): SenderFields {
    const stored: SenderFields = {};
    if (sender.senderName !== undefined) {
        const name = sender.senderName.trim();
        stored.senderName = name === orgName.trim() ? '' : name;
    }
    if (sender.senderAddress !== undefined) {
        const address = sender.senderAddress.trim();
        if (address && !validateEmailAddress(address)) {
            throw new ApiError(400, `${address} is not a valid sender address`);
        }
        stored.senderAddress = address === defaultSenderAddress(getMailDomain()) ? '' : address;
    }
    return stored;
}

// Postfix sends as any address on the mail domain, a relay only when the admin says it may; everyone else goes out "via".
function sendsAsThemselves(address: string): boolean {
    return isInternalAddress(address) && (isMailEnabled() || getServerSettings().mail.relaySendsAsUsers);
}

// With hosted mail, through the bundled Postfix (SMTP_HOST), which relays; without, through SMTP_RELAY_* itself.
function smtpHost(): string | undefined {
    return isMailEnabled() ? process.env['SMTP_HOST'] || undefined : getRelayHost();
}

export function createTransport(): Mail {
    const host = smtpHost();
    if (!host) {
        throw new Error(
            isMailEnabled()
                ? 'SMTP_HOST is unset: with hosted mail the API sends through the bundled Postfix.'
                : 'No mail relay is configured: this server hosts no mailboxes and SMTP_RELAY_HOST is unset, so it cannot send email. Run ./eigen setup and name a relay.',
        );
    }
    if (isMailEnabled()) {
        // Postfix owns TLS toward the internet; its own certificate is self-signed or missing.
        return nodemailer.createTransport({
            host,
            port: Number(process.env['SMTP_PORT'] || 25),
            secure: false,
            requireTLS: false,
            tls: { rejectUnauthorized: false },
            connectionTimeout: CONNECTION_TIMEOUT_MS,
        });
    }
    const port = Number(process.env['SMTP_RELAY_PORT'] || DEFAULT_RELAY_PORT);
    const user = process.env['SMTP_RELAY_USER'];
    const pass = process.env['SMTP_RELAY_PASSWORD'];
    if (user && !pass) {
        throw new Error(
            'SMTP_RELAY_USER is set without SMTP_RELAY_PASSWORD. ' +
                'Set both to authenticate to the relay, or neither for an anonymous one.',
        );
    }
    return nodemailer.createTransport({
        host,
        port,
        // Port 465 is implicit TLS; anything else starts plain and upgrades with STARTTLS.
        secure: port === 465,
        auth: user && pass ? { user, pass } : undefined,
        // Credentials only over verified TLS: without requireTLS, a relay offering no STARTTLS gets them in the clear.
        requireTLS: Boolean(user),
        tls: { rejectUnauthorized: Boolean(user) },
        connectionTimeout: CONNECTION_TIMEOUT_MS,
    });
}

export function buildMailOptions(message: OutboundMail): Mail.Options {
    const person = message.from;
    let from = systemSender();
    if (person && sendsAsThemselves(person.address)) from = person;
    else if (person) from = { name: `${person.name || person.address} via ${getOrgName()}`, address: from.address };
    const options: Mail.Options = {
        from,
        to: message.to,
        subject: message.subject,
        text: message.text,
    };
    if (person?.address && from !== person) options.replyTo = person;
    if (message.cc?.length) options.cc = message.cc;
    if (message.bcc?.length) options.bcc = message.bcc;
    if (message.html) options.html = message.html;
    if (message.messageId) options.messageId = message.messageId;
    if (message.inReplyTo) options.inReplyTo = message.inReplyTo;
    if (message.references) options.references = message.references;
    // nodemailer replaces the envelope rather than merging it: without `from` the reverse path is empty.
    if (message.envelope) options.envelope = { from: from.address, to: message.envelope.to };
    if (message.autoReply) {
        options.envelope = { to: message.to.map((recipient) => recipient.address) };
        options.headers = { 'Auto-Submitted': 'auto-replied', 'X-Auto-Response-Suppress': 'All', Precedence: 'bulk' };
    }
    if (message.attachments?.length) options.attachments = message.attachments;
    if (message.icalEvent) {
        // Apple Mail shows each calendar part as an invitation, so the event goes once, as the body (RFC 6047).
        options.alternatives = [
            {
                content: message.icalEvent.content,
                contentType: `${ICS_MIME}; charset=utf-8; method=${message.icalEvent.method}`,
                contentTransferEncoding: 'base64',
            },
        ];
    }
    return options;
}

// Throws the transport's error, where sendMail logs it; for a caller that hands the relay's answer back. A server
// that refuses only some recipients still takes the message for the rest, so that is no error.
export async function sendMailOrThrow(message: OutboundMail): Promise<string[]> {
    const info = await createTransport().sendMail(buildMailOptions(message));
    return (info.rejected ?? []).map(cleanAddress);
}

export async function sendMail(message: OutboundMail): Promise<boolean> {
    return (await trySendMail(message)).sent;
}

// Unsent with no one refused, the server was not reached, failed otherwise or refused someone only for now: nothing the
// sender fixes by changing an address.
export async function trySendMail(message: OutboundMail): Promise<SendOutcome> {
    // A demo box has no MTA, nor has dev without a mail host, and a real send would throw on every share or invite.
    if ((!isProduction() && !smtpHost()) || isDemo()) {
        const { from } = buildMailOptions(message);
        console.log('[DEV] Skipping email:', { from, to: message.to, subject: message.subject });
        return { sent: true, refused: [] };
    }
    try {
        const refused = await sendMailOrThrow(message);
        if (refused.length) console.error(`[mailer] A mail was refused for ${refused.join(', ')}`);
        return { sent: true, refused };
    } catch (error) {
        // nodemailer puts the server's own reply, like "553 5.7.1 Sender address rejected", on `response`. When the
        // server refused every recipient, it lists them on `rejected` and the reply for each on `rejectedErrors`.
        const reason = error instanceof Error && 'response' in error ? error.response : error;
        // Without the subject, which is private and holds the code in a guest's code mail.
        console.error('[mailer] Sending a mail failed:', reason);
        if (!(error instanceof Error && 'rejected' in error && Array.isArray(error.rejected))) {
            return { sent: false, refused: [] };
        }
        // A refusal for now, such as greylisting or a lookup while the API restarts, says nothing about the address.
        const refusals: unknown[] =
            'rejectedErrors' in error && Array.isArray(error.rejectedErrors) ? error.rejectedErrors : [];
        const forGood = refusals.every(
            (refusal) => refusal instanceof Error && 'permanent' in refusal && refusal.permanent === true,
        );
        const refused = error.rejected.filter((address) => typeof address === 'string').map(cleanAddress);
        return { sent: false, refused: forGood ? refused : [] };
    }
}

export async function composeRfc822(message: OutboundMail): Promise<Buffer> {
    return new MailComposer(buildMailOptions(message)).compile().build();
}
