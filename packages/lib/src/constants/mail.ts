// The mail limits and defaults the app and the API share, such as the caps on one outgoing message and on one bulk
// request, so the composer refuses what the server would refuse.

// The composer enforces the reference cap too, so a 21st linked document is refused before it 422s every save.
export const MAX_SEND_RECIPIENTS = 100;
export const MAX_SEND_REFERENCES = 20;

// The most messages one move, delete or flag request names. The app sends a larger selection in turns of this many.
export const MAX_BULK_MESSAGE_IDS = 10_000;

// Length of the list preview (`EmailSummary.textShort`) as stored for drafts and as served by the list route.
export const MAIL_PREVIEW_CHARS = 200;

// One whole `.eml`: the preview guard and the import refuse a bigger file. It equals the cap on one outgoing
// attachment, but is a separate fact, so a separate constant.
export const EML_MAX_BYTES = 25 * 1024 * 1024;

// The relay port when SMTP_RELAY_PORT names none: submission, which every relay offers.
export const DEFAULT_RELAY_PORT = 587;

// The system sender while the admin names none.
export function defaultSenderAddress(mailDomain: string): string {
    return `noreply@${mailDomain}`;
}
