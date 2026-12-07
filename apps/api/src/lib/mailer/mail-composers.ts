// Builds the ready-made emails Eigen sends for its own features, such as a share notice, an access request
// or a sign-in code. Each returns an OutboundMail for sendMail: the HTML in the shared email shell, and a
// plain-text version of the same message.

import { formatDayMonth, formatTime } from '@workspace/lib/date';
import { escapeHtml, stripTagsServer } from '@workspace/lib/html';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_TYPE_STICKIES, stripEigenExtension } from '@workspace/lib/types/drive';
import { toAttachmentReference } from '@workspace/lib/types/drive-reference';
import {
    buildAttachmentUrl,
    EMAIL_BORDER,
    EMAIL_LINK,
    EMAIL_MUTED,
    EMAIL_TEXT,
    renderEigenEmail,
} from './mail-template';
import type { OutboundMail } from './mailer';

// Takes HTML, so the caller escapes what a person wrote.
function quoteBlock(html: string): string {
    return `<div style="margin-top:12px;padding:12px;border-left:3px solid ${EMAIL_BORDER};color:${EMAIL_TEXT};font-size:14px;line-height:1.5">${html}</div>`;
}

export function composeShareEmail(
    path: DrivePath,
    recipientEmail: string,
    actor: { name: string; email: string },
): OutboundMail {
    const displayName = stripEigenExtension(path.name);
    const actorDisplay = actor.name || actor.email;
    const subject = `${actorDisplay} shared "${displayName}" with you`;
    const url = buildAttachmentUrl(toAttachmentReference(path), recipientEmail);
    const html = renderEigenEmail({
        title: subject,
        bodyHtml: `<p style="font-size:14px;line-height:1.5">${escapeHtml(actorDisplay)} shared a document with you. Open it from the link below.</p>`,
        links: [{ name: displayName, href: url }],
        footerLine: `Shared by ${actorDisplay}`,
    });
    return {
        from: { name: actor.name, address: actor.email },
        to: [{ name: '', address: recipientEmail }],
        subject,
        text: `${actorDisplay} shared "${displayName}" with you.\n\n${url}`,
        html,
    };
}

// What an assignment is called: a card on a Stickies board, and a task in every other document.
function assignedNoun(path: DrivePath): string {
    return path.type === DRIVE_TYPE_STICKIES ? 'card' : 'task';
}

// The assignment mail's subject, and the title of the notification the assignee gets with it.
export function assignedTitle(path: DrivePath, actor: { name: string; email: string }): string {
    return `${actor.name || actor.email} assigned you a ${assignedNoun(path)} on "${stripEigenExtension(path.name)}"`;
}

export function composeAssignedEmail(
    path: DrivePath,
    recipientEmail: string,
    actor: { name: string; email: string },
    chatName: string,
    card: string | undefined,
): OutboundMail {
    const displayName = stripEigenExtension(path.name);
    const actorDisplay = actor.name || actor.email;
    const subject = assignedTitle(path, actor);
    const url = new URL(buildAttachmentUrl(toAttachmentReference(path), recipientEmail));
    url.searchParams.set('chat', chatName);
    const html = renderEigenEmail({
        title: subject,
        bodyHtml: `<p style="font-size:14px;line-height:1.5">${escapeHtml(actorDisplay)} assigned you a ${assignedNoun(path)}. Open it from the link below.</p>${card ? quoteBlock(escapeHtml(card)) : ''}`,
        links: [{ name: displayName, href: url.toString() }],
        footerLine: `Assigned by ${actorDisplay}`,
    });
    const textParts = [`${subject}.`];
    if (card) textParts.push(card);
    textParts.push(url.toString());
    return {
        from: { name: actor.name, address: actor.email },
        to: [{ name: '', address: recipientEmail }],
        subject,
        text: textParts.join('\n\n'),
        html,
    };
}

export function composeAccessRequestEmail(
    path: DrivePath,
    owner: { name: string; email: string },
    requester: { name: string; email: string },
    message: string | null,
): OutboundMail {
    const displayName = stripEigenExtension(path.name);
    const requesterDisplay = requester.name || requester.email;
    const subject = `${requesterDisplay} requested access to "${displayName}"`;
    const messageBlock = message ? quoteBlock(escapeHtml(message).replace(/\n/g, '<br>')) : '';
    const url = buildAttachmentUrl(toAttachmentReference(path));
    const html = renderEigenEmail({
        title: subject,
        bodyHtml: `<p style="font-size:14px;line-height:1.5">${escapeHtml(requesterDisplay)} (<a href="mailto:${escapeHtml(requester.email)}" style="color:${EMAIL_LINK}">${escapeHtml(requester.email)}</a>) is requesting access. Open the document and grant them access from the share dialog.</p>${messageBlock}`,
        links: [{ name: displayName, href: url }],
        footerLine: `Access request from ${requesterDisplay}`,
    });
    const textParts = [`${requesterDisplay} requested access to "${displayName}".`];
    if (message) textParts.push(`Message: ${message}`);
    textParts.push(url);
    return {
        from: { name: requesterDisplay, address: requester.email },
        to: [{ name: owner.name, address: owner.email }],
        subject,
        text: textParts.join('\n\n'),
        html,
    };
}

export function composeCollaboratorsEmail(
    path: DrivePath,
    subject: string | null,
    htmlMessage: string,
    sender: { name: string; email: string },
    recipientEmail: string,
): OutboundMail {
    const displayName = stripEigenExtension(path.name);
    const resolvedSubject = subject?.trim() || displayName;
    const senderDisplay = sender.name || sender.email;
    const url = buildAttachmentUrl(toAttachmentReference(path), recipientEmail);
    const html = renderEigenEmail({
        title: resolvedSubject,
        bodyHtml: htmlMessage,
        links: [{ name: displayName, href: url }],
        footerLine: `Sent from ${senderDisplay}`,
    });
    const textBody = stripTagsServer(htmlMessage);
    return {
        from: { name: sender.name, address: sender.email },
        to: [{ name: '', address: recipientEmail }],
        subject: resolvedSubject,
        text: `${textBody}\n\n${url}`,
        html,
    };
}

// System emails carry no from-address, so buildMailOptions stamps the system sender on them.
export function composeOtpEmail(
    recipient: { name: string; email: string },
    code: string,
    kind: '2fa' | 'guest',
    orgName: string,
    // The `@domain #code` trailer is what iOS Mail's Security Code AutoFill reads from the
    // text/plain part; 'localhost' skips it, since binding a code to localhost is meaningless.
    domain: string,
): OutboundMail {
    const subject = kind === '2fa' ? 'Your verification code' : 'Your guest access code';
    const intro =
        kind === '2fa'
            ? 'Use the code below to finish signing in:'
            : 'Use the code below to access your shared documents:';
    const expiry =
        kind === '2fa'
            ? 'This code expires in 5 minutes.'
            : 'This code expires in 15 minutes. If you asked for more than one, only the newest works.';
    const html = renderEigenEmail({
        title: subject,
        bodyHtml:
            `<p style="font-size:14px;line-height:1.5">${intro}</p>` +
            `<p style="font-family:ui-monospace,Menlo,monospace;font-size:28px;font-weight:600;letter-spacing:4px;margin:16px 0">${escapeHtml(code)}</p>` +
            `<p style="font-size:13px;color:${EMAIL_MUTED}">${expiry}</p>`,
        footerLine: orgName,
    });
    const lines = [`${intro.replace(/:$/, '')}: ${code}`, '', expiry];
    if (domain !== 'localhost') {
        lines.push('', `@${domain} #${code}`);
    }
    return {
        to: [{ name: recipient.name, address: recipient.email }],
        subject,
        text: lines.join('\n'),
        html,
    };
}

// No link, so a phishing mail dressed as this one stands out: the admin is named by address, since their name could
// hold one. No admin means the server's command line removed it.
export function composeTwoFactorRemovedEmail(
    recipient: { name: string; email: string },
    admin: { email: string } | null,
    at: Date,
    orgName: string,
): OutboundMail {
    const subject = '2FA was removed from your account';
    const who = admin?.email ?? 'Whoever runs this server, from its command line,';
    const when = `${formatDayMonth(at, { year: true, timeZone: 'UTC' })} at ${formatTime(at, 'UTC')} UTC`;
    const paragraphs = [
        `${who} removed two-factor authentication (2FA) from your ${orgName} account on ${when}.`,
        'You now sign in with your password alone, and your mail, calendar and file apps accept your account password. To turn 2FA back on, open Two-factor authentication in Space.',
        "If you didn't expect this, tell an admin.",
    ];
    const html = renderEigenEmail({
        title: subject,
        bodyHtml: paragraphs
            .map((paragraph) => `<p style="font-size:14px;line-height:1.5">${escapeHtml(paragraph)}</p>`)
            .join(''),
    });
    return {
        to: [{ name: recipient.name, address: recipient.email }],
        subject,
        text: paragraphs.join('\n\n'),
        html,
    };
}

export function composeInviteEmail(
    recipientEmail: string,
    subject: string,
    bodyHtml: string,
    orgName: string,
): OutboundMail {
    const html = renderEigenEmail({
        title: subject,
        bodyHtml,
        footerLine: orgName,
    });
    return {
        to: [{ name: '', address: recipientEmail }],
        subject,
        text: stripTagsServer(bodyHtml),
        html,
    };
}
