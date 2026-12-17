/// <reference path="../mail-modules.d.ts" />

export type { PartHeaders } from './headers';
export { REPLIED_TO_HEADER } from './headers';
export { htmlToText, inlineCidImages, isOversizeHtml, MAIL_HTML_MAX_BYTES, withoutDataUris } from './html';
export { parseMail } from './parse';
export { splitMime } from './split';
