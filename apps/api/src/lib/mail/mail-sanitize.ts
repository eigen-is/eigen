// Cleans a message's HTML before anyone renders it. It builds a DOM of the whole body, which a crafted message can make
// slow and huge, so it runs only in the transform child, for the reader and for the `.eml` preview, which cleans more
// strictly. The API's own process never calls it.

import DOMPurify from 'isomorphic-dompurify';
import { timeSync } from '../../utils/timing';
import { MAIL_HTML_MAX_BYTES } from './mail-parser/html';

// The rule for every surface that renders a message: `target` keeps an attachment pill out of the mail view, and a
// <form> DOMPurify would keep by default can post the reader's input anywhere.
export const READER_SANITIZE_CONFIG = { FORCE_BODY: true, ADD_ATTR: ['target'], FORBID_TAGS: ['form'] };

// Every surface that renders a message sanitizes here, a stricter one with its own config.
export function sanitizeMailHtml(html: string, config: typeof READER_SANITIZE_CONFIG = READER_SANITIZE_CONFIG): string {
    return timeSync('sanitize mail', () => {
        const body = DOMPurify.sanitize(html, { ...config, RETURN_DOM: true });
        // Its string form is empty for a parse that ran out of memory, which reads as a message without a body.
        if (!body) throw new Error("A message's HTML could not be parsed");
        return body.innerHTML;
    });
}

export function sanitizeForReader(html: string): string {
    const clean = sanitizeMailHtml(html);
    // A parser repeats what a message left open, and the API's event loop pays for every byte of the result.
    if (Buffer.byteLength(clean) > Buffer.byteLength(html) + MAIL_HTML_MAX_BYTES) {
        throw new Error("A message's HTML grew too large as it was cleaned");
    }
    return clean.replace(/\s+/g, ' ').trim();
}
