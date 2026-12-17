// A person's away reply: the automatic answer delivery sends to a sender's first mail while the person is away. The
// settings route stamps when the reply turned on, and delivery asks awayReplyFor, before it stores the mail, whether
// this mail gets the reply. Only a person, never a team or a role address, has one, and only while the spam filter
// runs, since without its verdict the reply would answer spam and forged senders.

import type { ParsedMail } from '@workspace/lib/types/mail';
import type { AwayReply } from '@workspace/lib/types/settings';
import { addressLocalPart, wireAddress } from '@workspace/lib/validation';
import { isSpamFilterEnabled } from '../config/env';
import { WindowLimiter } from '../core/window-limiter';
import type { OutboundMail } from '../mailer/mailer';
import { systemSender } from '../mailer/mailer';
import type { User } from '../user';
import type { Mail } from './mail-domain';
import { htmlToText } from './mail-parser';

// The person the mail is for, read fresh for this delivery, and their stored reply.
export type AwayRecipient = { user: User; reply: AwayReply | undefined };

const DAY_MS = 24 * 60 * 60 * 1000;
const DAILY = new WindowLimiter(DAY_MS, 100);

// Mailing lists and programs, which read no reply (RFC 3834 § 3.2).
const PROGRAM_SENDER = /^(mailer-daemon|listserv|majordomo|owner-.*|.*-request|no-?reply)$/i;

// A save while the reply is not running starts it anew, whether it turns on, was saved before its first day or has
// ended: whoever wrote before gets the next reply too, and it never reaches back before the save.
export function withAwayReplySince(stored: AwayReply | undefined, change: AwayReply, now: number): AwayReply {
    const started = Math.max(stored?.start ?? 0, stored?.since ?? 0) <= now;
    const running = stored?.on === true && started && (stored.end == null || stored.end > now);
    return (change.on ?? stored?.on) && !running ? { ...change, since: now } : change;
}

// The message as plain text, empty when it holds no words, such as an editor's empty paragraph.
export function awayReplyText(html = ''): string {
    return htmlToText(html).trim();
}

// The reply to send for this mail, or null. The daily cap is taken last, so only a reply that goes out counts.
export function awayReplyFor(mail: Mail, away: AwayRecipient, parsed: ParsedMail, now: number): OutboundMail | null {
    const { user, reply } = away;
    if (!isSpamFilterEnabled() || user.deactivatedAt || !reply?.on) return null;
    const { html = '' } = reply;
    const text = awayReplyText(html);
    if (!text) return null;
    const start = Math.max(reply.start ?? 0, reply.since ?? 0);
    if (now < start || (reply.end != null && now >= reply.end)) return null;

    const from = parsed.from?.value[0]?.address;
    const returnPath = parsed.returnPath;
    if (!from || !returnPath || parsed.automated) return null;
    const own = new Set([wireAddress(user.email)]);
    const senders = [from, returnPath];
    if (senders.some((address) => own.has(wireAddress(address)) || PROGRAM_SENDER.test(addressLocalPart(address)))) {
        return null;
    }
    if (wireAddress(returnPath) === wireAddress(systemSender().address)) return null;
    const recipients = [parsed.to, parsed.cc].flat().flatMap((list) => list?.value ?? []);
    if (!recipients.some((recipient) => own.has(wireAddress(recipient.address ?? '')))) return null;
    if (mail.hasMailFromSince(from, new Date(start), own) || !DAILY.take(user.id)) return null;

    const references = [parsed.references ?? []].flat();
    return {
        from: { name: user.name, address: user.email },
        to: [{ name: '', address: returnPath }],
        subject: parsed.subject ? `Auto: ${parsed.subject}` : 'Automated reply',
        html,
        text,
        ...(parsed.messageId && { inReplyTo: parsed.messageId, references: [...references, parsed.messageId] }),
        autoReply: true,
    };
}
