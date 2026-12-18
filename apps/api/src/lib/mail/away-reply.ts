// A person's away reply: the automatic answer to mail that arrives while they are away, which each sender gets once.
// Delivery calls sendAwayReply after it stored a mail in the inbox, and nothing waits for it. Who got the reply is kept
// in the person's settings, and the settings route starts over when the switch or a day changes. Only a person, never a
// team or a role address, has a reply, and only while the spam filter runs, since without its verdict the reply would
// answer spam and forged senders.

import type { ParsedMail } from '@workspace/lib/types/mail';
import type { UserSettings } from '@workspace/lib/types/settings';
import { awayReplyState } from '@workspace/lib/types/settings';
import { addressLocalPart, validateEmailAddress, wireAddress } from '@workspace/lib/validation';
import { isSpamFilterEnabled } from '../config/env';
import type { JsonStore } from '../core/json-store';
import { WindowLimiter } from '../core/window-limiter';
import { sendMail, systemSender } from '../mailer/mailer';
import type { User } from '../user';
import { htmlToText } from './mail-parser';

// The person the mail is for, read fresh for this delivery, and their settings.
export type AwayPerson = { user: User; settings: JsonStore<UserSettings> };

const DAY_MS = 24 * 60 * 60 * 1000;
const DAILY = new WindowLimiter(DAY_MS, 100);

// Past it no reply goes out, so the settings file stays a few megabytes at most however long someone is away.
export const AWAY_TOLD_MAX = 10_000;

// Mailing lists and programs, which read no reply (RFC 3834 § 3.2).
const PROGRAM_SENDER = /^(mailer-daemon|listserv|majordomo|owner-.*|.*-request|no-?reply)$/i;

export async function sendAwayReply({ user, settings }: AwayPerson, mail: ParsedMail): Promise<void> {
    const { email, awayTold = {} } = settings.get();
    const reply = email?.awayReply;
    if (!isSpamFilterEnabled() || user.deactivatedAt || awayReplyState(reply, Date.now()) !== 'running') return;

    const from = mail.from?.value[0]?.address ?? '';
    const returnPath = mail.returnPath ?? '';
    const own = wireAddress(user.email);
    const unanswerable = (address: string) =>
        !validateEmailAddress(address) ||
        wireAddress(address) === own ||
        PROGRAM_SENDER.test(addressLocalPart(address));
    if (mail.automated || unanswerable(from) || unanswerable(returnPath)) return;
    if (wireAddress(returnPath) === wireAddress(systemSender().address)) return;
    const recipients = [mail.to, mail.cc].flat().flatMap((list) => list?.value ?? []);
    if (!recipients.some(({ address }) => wireAddress(address ?? '') === own)) return;

    const sender = wireAddress(from);
    if (awayTold[sender] || Object.keys(awayTold).length >= AWAY_TOLD_MAX || !DAILY.take(user.id)) return;
    // Kept before the send, so a failure can leave somebody untold but never tells them twice.
    await settings.set({ awayTold: { [sender]: true } });

    const html = reply?.html ?? '';
    const references = [mail.references ?? []].flat();
    await sendMail({
        from: { name: user.name, address: user.email },
        to: [{ name: '', address: returnPath }],
        subject: mail.subject ? `Auto: ${mail.subject}` : 'Automated reply',
        html,
        text: htmlToText(html),
        ...(mail.messageId && { inReplyTo: mail.messageId, references: [...references, mail.messageId] }),
        autoReply: true,
    });
}
