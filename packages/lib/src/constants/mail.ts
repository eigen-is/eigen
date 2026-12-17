// The mail limits and defaults the app and the API share, such as the caps on one outgoing message, so the composer
// refuses what the server would refuse and a notice names the age the server goes by.

// One page of a mailbox's list.
export const MAIL_PAGE_SIZE = 200;

// How long a message stays in Spam before the server deletes it.
export const JUNK_MAX_AGE_DAYS = 30;

// The composer enforces the reference cap too, so a 21st linked document is refused before it 422s every save.
export const MAX_SEND_RECIPIENTS = 100;
export const MAX_SEND_REFERENCES = 20;

// The subject of a mail to the people a file is shared with.
export const SHARE_SUBJECT_MAX_LENGTH = 200;
// The text of that mail, and of a request for access.
export const SHARE_MESSAGE_MAX_LENGTH = 10_000;

// The away reply's message, which goes to strangers, so it can't fill their inbox.
export const AWAY_REPLY_HTML_MAX_LENGTH = 20_000;

// Length of the list preview (`EmailSummary.textShort`) as stored for drafts and as served by the list route.
export const MAIL_PREVIEW_MAX_LENGTH = 200;

// One whole `.eml`: the preview guard and the import refuse a bigger file. It equals the cap on one outgoing
// attachment, but is a separate fact, so a separate constant.
export const EML_MAX_BYTES = 25 * 1024 * 1024;

// The relay port when SMTP_RELAY_PORT names none: submission, which every relay offers.
export const DEFAULT_RELAY_PORT = 587;

// The system sender while the admin names none.
export function defaultSenderAddress(mailDomain: string): string {
    return `noreply@${mailDomain}`;
}
