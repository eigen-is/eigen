// The browser's way to the API and to the other apps. It resolves the API host, builds the Eden Treaty clients every
// domain hook calls, and spells the URLs that Eden can't serve, such as downloads, uploads, previews and the
// WebSocket for collaboration. It also builds the links between apps, such as openDocument for a Drive item, and
// checks that the page a sign-in goes on to is one of them.

import type { app } from '@apps/api';
import { treaty } from '@elysiajs/eden';
import { MAILBOX_INBOX, mailboxUrlSegment } from '../constants/mailboxes';
import { isInlineEditable } from '../constants/preview';
import type { DriveItemRef, DrivePath } from '../types/drive';
import {
    DRIVE_TYPE_CHAT,
    DRIVE_TYPE_DOC,
    DRIVE_TYPE_SHEETS,
    DRIVE_TYPE_SLIDES,
    DRIVE_TYPE_STICKIES,
    DRIVE_TYPE_VECTOR,
    isFolderType,
} from '../types/drive';
import type { DocumentImportOptions } from '../types/drive-convert';
import { isImageMime } from '../types/file-kinds';
import { reviveTimestamp } from './revive-timestamp';

// A relative VITE_API_HOST (e.g. "/eigen") gets prefixed with window.location.origin at module load, so the same bundle
// works on the public domain, a LAN IP or a tunnel. The WebSocket and SSE helpers need it absolute.
function resolveApiHost(): string {
    const raw = import.meta.env.VITE_API_HOST || '';
    if (/^https?:\/\//.test(raw)) return raw;
    const prefix = raw.startsWith('/') ? raw : raw ? `/${raw}` : '';
    // There is no window.origin in SSR or unit tests, so synthesize an absolute URL that module-load-time consumers
    // (treaty, better-auth's URL validator) accept.
    if (typeof window === 'undefined') return `http://localhost${prefix}`;
    return `${window.location.origin}${prefix}`;
}

export const API_HOST = resolveApiHost();

// Protocol surfaces live on the API's public origin, not under the API path prefix: Caddy serves /dav/* at the origin
// root and IMAP/SMTP listen on the hostname.
export const SERVER_HOSTNAME = new URL(API_HOST).hostname;
export const DAV_HOST = `${new URL(API_HOST).origin}/dav`;

export const api = treaty<app>(API_HOST, {
    fetch: {
        credentials: 'include',
    },
    parseDate: false,
    onResponse: parseJsonReply,
});

export const contactsApi = api.contacts;
export const mailApi = api.mail;
export const publicApi = api.p;
export const driveApi = api.drive;
export const homeApi = api.home;
export const chatApi = api.chat;
export const collabApi = api.collab;
export const calendarApi = api.calendar;
export const spaceApi = api.space;
export const teamApi = api.team;
export const usersApi = api.users;
export const notificationApi = api.notifications;
export const searchApi = api.search;
export const settingsApi = api.settings;
export const setupApi = api.setup;
export const waitlistApi = api.waitlist;
export const backupApi = api.admin.backup;
export const serverBackupApi = api.admin['server-backup'];

// Eden would make a Date of any string that reads as one, a title included, so JSON is parsed here instead. Eden
// takes a hook's answer as the data before it looks at the status, so a refusal is left for Eden to read.
async function parseJsonReply(copy: Response): Promise<unknown> {
    if (copy.ok && copy.headers.get('content-type')?.split(';')[0] === 'application/json') {
        return JSON.parse(await copy.text(), reviveTimestamp);
    }
    // Eden hands over a clone, which would buffer the body beside the original until someone reads or cancels it.
    copy.body?.cancel().catch(() => {});
    return undefined;
}

// Unset is a same-origin relative link, what production serves.
const SPACE_APP_URL = import.meta.env.VITE_APP_SPACE_URL ?? '';
const MAIL_APP_URL = import.meta.env.VITE_APP_MAIL_URL ?? '';
const CONTACTS_APP_URL = import.meta.env.VITE_APP_CONTACTS_URL ?? '';
const DRIVE_APP_URL = import.meta.env.VITE_APP_DRIVE_URL ?? '';
const DOCS_APP_URL = import.meta.env.VITE_APP_DOCS_URL ?? '';
const STICKIES_APP_URL = import.meta.env.VITE_APP_STICKIES_URL ?? '';
const CHAT_APP_URL = import.meta.env.VITE_APP_CHAT_URL ?? '';
const SLIDES_APP_URL = import.meta.env.VITE_APP_SLIDES_URL ?? '';
const SHEETS_APP_URL = import.meta.env.VITE_APP_SHEETS_URL ?? '';
const VECTOR_APP_URL = import.meta.env.VITE_APP_VECTOR_URL ?? '';
const CALENDAR_APP_URL = import.meta.env.VITE_APP_CALENDAR_URL ?? '';
const ADMIN_APP_URL = import.meta.env.VITE_APP_ADMIN_URL ?? '';
// Only set in dev, where each app runs on its own port. In production the index app is
// served same-origin at root, so an unset value falls back to a relative `/support` link.
const INDEX_APP_URL = import.meta.env.VITE_APP_INDEX_URL ?? '';

// An app's own page ends in a slash: the web server answers `/mail` with a redirect to `/mail/`.
const joinAppUrl = (baseUrl: string, path = '') => `${baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;

export const getSpaceAppUrl = (path?: string) => joinAppUrl(SPACE_APP_URL, path);
export const getMailAppUrl = (path?: string) => joinAppUrl(MAIL_APP_URL, path);
export const getContactsAppUrl = (path?: string) => joinAppUrl(CONTACTS_APP_URL, path);
export const getDriveAppUrl = (path?: string) => joinAppUrl(DRIVE_APP_URL, path);
export const getDocsAppUrl = (path?: string) => joinAppUrl(DOCS_APP_URL, path);
export const getStickiesAppUrl = (path?: string) => joinAppUrl(STICKIES_APP_URL, path);
export const getChatAppUrl = (path?: string) => joinAppUrl(CHAT_APP_URL, path);
export const getSlidesAppUrl = (path?: string) => joinAppUrl(SLIDES_APP_URL, path);
export const getSheetsAppUrl = (path?: string) => joinAppUrl(SHEETS_APP_URL, path);
export const getVectorAppUrl = (path?: string) => joinAppUrl(VECTOR_APP_URL, path);
export const getCalendarAppUrl = (path?: string) => joinAppUrl(CALENDAR_APP_URL, path);
export const getAdminAppUrl = (path?: string) => joinAppUrl(ADMIN_APP_URL, path);
export const getIndexAppUrl = (path?: string) => joinAppUrl(INDEX_APP_URL, path);

const getChatRoomUrl = (ownerId: string, mountId: string, chatId: string) =>
    getChatAppUrl(`${ownerId}/${mountId}/${chatId}`);

const getDocUrl = (ownerId: string, mountId: string, pathId: string) =>
    getDocsAppUrl(`doc/${ownerId}/${mountId}/${pathId}`);

const getStickiesBoardUrl = (ownerId: string, mountId: string, pathId: string) =>
    getStickiesAppUrl(`board/${ownerId}/${mountId}/${pathId}`);

const getSlideUrl = (ownerId: string, mountId: string, pathId: string) =>
    getSlidesAppUrl(`slide/${ownerId}/${mountId}/${pathId}`);

const getSheetUrl = (ownerId: string, mountId: string, pathId: string) =>
    getSheetsAppUrl(`sheet/${ownerId}/${mountId}/${pathId}`);

const getVectorUrl = (ownerId: string, mountId: string, pathId: string) =>
    getVectorAppUrl(`vector/${ownerId}/${mountId}/${pathId}`);

// One mailbox of one account in the Mail app, with the search params its route reads, such as mailId.
export function getMailboxUrl(ownerId: string, mailbox: string, params: Record<string, string> = {}): string {
    const search = new URLSearchParams(params).toString();
    const path = `${ownerId}/${mailboxUrlSegment(mailbox)}`;
    return getMailAppUrl(search ? `${path}?${search}` : path);
}

export const getMailComposeUrl = (ownerId: string, address: string) =>
    getMailboxUrl(ownerId, MAILBOX_INBOX, { mode: 'compose', to: address });

// Each attachment's `ownerId/mountId/pathId` rides the URL so the Mail route can re-fetch its DrivePath and seed the
// composer's `driveReferences`.
export function openMailComposeWith(ownerId: string, opts: { to?: string; attachments?: readonly DrivePath[] }): void {
    const params: Record<string, string> = { mode: 'compose' };
    if (opts.to) params.to = opts.to;
    if (opts.attachments?.length) {
        params.attach = opts.attachments.map((a) => `${a.ownerId}/${a.mountId}/${a.id}`).join(',');
    }
    window.location.href = getMailboxUrl(ownerId, MAILBOX_INBOX, params);
}

export const getSpaceProfileUrl = () => getSpaceAppUrl('user');
export const getSpaceAwayReplyUrl = () => getSpaceAppUrl('email#away-reply');
export const getSpacePasswordUrl = () => getSpaceAppUrl('security/password');
export const getSupportUrl = () => getIndexAppUrl('support');
export const getLicensesUrl = () => getIndexAppUrl('licenses');
export const getChangelogUrl = () => getIndexAppUrl('changelog');
export const getSpaceLogin2faUrl = (back?: string) => withWayBack(getSpaceAppUrl('login-2fa'), back);
export const getSpaceSetup2faUrl = (back?: string) => withWayBack(getSpaceAppUrl('setup-2fa'), back);

// Space may be on another origin, so its sign-in steps take a full URL to come back to.
function withWayBack(url: string, back?: string): string {
    if (!back) return url;
    return `${url}?${new URLSearchParams({ redirect: new URL(safeRedirect(back), window.location.href).href })}`;
}

// A `redirect` param is anyone's to write: only a path on this origin or a page of one of Eigen's apps stays. A path
// resolves against this origin, where `//evil` and `/\evil` turn out to name another host.
export function safeRedirect(target: string): string {
    const here = window.location.origin;
    const base = target.startsWith('/') ? here : undefined;
    if (!URL.canParse(target, base)) return '/';
    // An unset app URL is a link on this origin.
    const appOrigins = new Set(
        [
            SPACE_APP_URL,
            MAIL_APP_URL,
            CONTACTS_APP_URL,
            DRIVE_APP_URL,
            DOCS_APP_URL,
            STICKIES_APP_URL,
            CHAT_APP_URL,
            SLIDES_APP_URL,
            SHEETS_APP_URL,
            VECTOR_APP_URL,
            CALENDAR_APP_URL,
            ADMIN_APP_URL,
            INDEX_APP_URL,
        ].map((url) => new URL(url || '/', here).origin),
    );
    return appOrigins.has(new URL(target, base).origin) ? target : '/';
}

// The `redirect` search value of a sign-in page, as the router parsed it: one that is no text counts as none.
export function readRedirect(value: unknown): string | undefined {
    return typeof value === 'string' && value ? safeRedirect(value) : undefined;
}

export const getPublicAvatarUrl = (id: string) => `${API_HOST}/p/avatar/${encodeURIComponent(id)}`;
// Demo-instance entry: mints a random seeded persona session and 302s into the app.
export const getDemoEnterUrl = () => `${API_HOST}/p/demo/enter`;
export const getSSEEventsUrl = (ownerId: string) => `${API_HOST}/sse/${ownerId}/events`;
export const getContactsAvatarUploadUrl = (ownerId: string) => `${API_HOST}/contacts/${ownerId}/avatar`;
export const getContactsExportUrl = (ownerId: string) => `${API_HOST}/contacts/${ownerId}/export`;
export const getContactsImportUrl = (ownerId: string) => `${API_HOST}/contacts/${ownerId}/import`;
export const getDriveFileUploadUrl = (ownerId: string, mountId: string, pathId: string) =>
    `${API_HOST}/drive/${ownerId}/${mountId}/file/${pathId}`;
export const getMailDraftAttachmentUploadUrl = (ownerId: string) =>
    `${API_HOST}/mail/${ownerId}/message/draft/attachment`;
export const getMailImportUrl = (ownerId: string) => `${API_HOST}/mail/${ownerId}/import`;
export const getMailExportUrl = (ownerId: string) => `${API_HOST}/mail/${ownerId}/export`;
export const getCalendarImportUrl = (ownerId: string, calendarId: string) =>
    `${API_HOST}/calendar/${ownerId}/import?calendarId=${encodeURIComponent(calendarId)}`;
export const getCalendarExportUrl = (ownerId: string) => `${API_HOST}/calendar/${ownerId}/export`;
export const getDriveDownloadUrl = (ownerId: string, mountId: string, pathId: string, updatedAt?: Date) =>
    `${API_HOST}/drive/${ownerId}/${mountId}/file/${pathId}/download${updatedAt ? `?v=${updatedAt.getTime()}` : ''}`;
// One zip of the items a form posts as `ids`, so it is a submit rather than an Eden call.
export const getDriveZipUrl = (ownerId: string, mountId: string) =>
    `${API_HOST}/drive/${ownerId}/${mountId}/path/download`;
export const getDriveExportUrl = (ownerId: string, mountId: string, pathId: string, format: string) =>
    `${API_HOST}/drive/${ownerId}/${mountId}/file/${pathId}/export/${format}`;
export const getDriveImportUrl = (
    ownerId: string,
    mountId: string,
    pathId: string,
    { mode, afterFrameId }: DocumentImportOptions,
) => {
    const query = new URLSearchParams({ mode });
    if (afterFrameId) query.set('afterFrameId', afterFrameId);
    return `${API_HOST}/drive/${ownerId}/${mountId}/file/${pathId}/import?${query}`;
};
export const getDriveImportFromDriveUrl = (ownerId: string, mountId: string, pathId: string) =>
    `${API_HOST}/drive/${ownerId}/${mountId}/file/${pathId}/import-from-drive`;
// Artifacts move as raw bodies: a download is a browser navigation and an upload streams the file, which no Eden call
// fits. The name rides the query, since a custom header would force a CORS preflight a split-origin setup can't answer.
export const getBackupArtifactUrl = (name: string) => `${API_HOST}/admin/backup/artifacts/${encodeURIComponent(name)}`;
export const getBackupUploadUrl = (name: string) =>
    `${API_HOST}/admin/backup/artifacts?name=${encodeURIComponent(name)}`;

export const getDriveEmbedUrl = (
    ownerId: string,
    mountId: string,
    pathId: string,
    fileName: string,
    updatedAt?: Date,
) =>
    `${API_HOST}/drive/${ownerId}/${mountId}/file/${pathId}/embed/${encodeURIComponent(fileName)}${updatedAt ? `?v=${updatedAt.getTime()}` : ''}`;
export const getDrivePreviewUrl = (ownerId: string, mountId: string, pathId: string, updatedAt?: Date) =>
    `${API_HOST}/drive/${ownerId}/${mountId}/file/${pathId}/preview${updatedAt ? `?v=${updatedAt.getTime()}` : ''}`;
export const getDriveThumbnailUrl = (ownerId: string, mountId: string, fileName: string, updatedAt?: Date) =>
    `${API_HOST}/drive/${ownerId}/${mountId}/thumb/${fileName}${updatedAt ? `?v=${updatedAt.getTime()}` : ''}`;
// Trashed items get none: the thumb route rejects paths in trash.
export const getDriveItemThumbnail = (path: DrivePath): { showThumbnail: boolean; thumbnailUrl?: string } => {
    const hasVisual = isImageMime(path.mimeType) || path.mimeType.startsWith('video/');
    const thumbnailUrl =
        path.thumbnail && !path.trashedAt
            ? getDriveThumbnailUrl(path.ownerId, path.mountId, path.thumbnail, path.updatedAt)
            : undefined;
    return { showThumbnail: hasVisual && !!thumbnailUrl, thumbnailUrl };
};
export const getCollabWebSocketUrl = (ownerId: string, mountId: string, pathId: string) =>
    `${API_HOST.replace('http', 'ws')}/ws/collab/${ownerId}/${mountId}/${pathId}`;
export const getCollabStateUrl = (ownerId: string, mountId: string, pathId: string) =>
    `${API_HOST}/collab/${ownerId}/${mountId}/${pathId}/state`;
const getInlineEditUrl = (ownerId: string, mountId: string, pathId: string) =>
    getDriveAppUrl(`edit/${ownerId}/${mountId}/${pathId}`);
export const getMailMessageDownloadUrl = (ownerId: string, messageId: string) =>
    `${API_HOST}/mail/${ownerId}/message/${messageId}/download`;
export const getMailAttachmentUrl = (ownerId: string, messageId: string, attachmentIndex: number, fileName: string) =>
    `${API_HOST}/mail/${ownerId}/message/${messageId}/attachment/${attachmentIndex}/${encodeURIComponent(fileName)}`;
export const getMailAttachmentEmbedUrl = (
    ownerId: string,
    messageId: string,
    attachmentIndex: number,
    fileName: string,
) =>
    `${API_HOST}/mail/${ownerId}/message/${messageId}/attachment/${attachmentIndex}/embed/${encodeURIComponent(fileName)}`;

function getDocumentUrl(path: DriveItemRef): string | undefined {
    if (path.type === DRIVE_TYPE_DOC) return getDocUrl(path.ownerId, path.mountId, path.id);
    if (path.type === DRIVE_TYPE_STICKIES) return getStickiesBoardUrl(path.ownerId, path.mountId, path.id);
    if (path.type === DRIVE_TYPE_SHEETS) return getSheetUrl(path.ownerId, path.mountId, path.id);
    if (path.type === DRIVE_TYPE_SLIDES) return getSlideUrl(path.ownerId, path.mountId, path.id);
    if (path.type === DRIVE_TYPE_VECTOR) return getVectorUrl(path.ownerId, path.mountId, path.id);
    if (path.type === DRIVE_TYPE_CHAT) return getChatRoomUrl(path.ownerId, path.mountId, path.id);
    return undefined;
}

// Same tab always: a button navigates here, and only a link in content opens a new tab.
export function openDocument(path: DriveItemRef) {
    const url = getDriveItemUrl(path);
    if (!url) {
        console.warn('Cannot open document. Unsupported type:', path.type);
        return;
    }
    window.location.href = url;
}

export function getDriveItemUrl(path: DriveItemRef, opts?: { card?: string; chat?: string }): string | undefined {
    let url = getDocumentUrl(path);
    if (!url) {
        if (isFolderType(path.type)) {
            url = getDriveAppUrl(`fs/${path.ownerId}/${path.mountId}/${path.id}`);
        } else if (isInlineEditable(path.mimeType, path.name)) {
            url = getInlineEditUrl(path.ownerId, path.mountId, path.id);
        }
    }
    if (!url) return undefined;
    if (opts?.card) return `${url}?card=${encodeURIComponent(opts.card)}`;
    if (opts?.chat) return `${url}?chat=${encodeURIComponent(opts.chat)}`;
    return url;
}

// Every item has a URL: an openable one, or Drive with the item's detail selected (plain files quick-look there). It is
// absolute because it leaves the page, on the clipboard or in a new tab, and production's app URLs are same-origin paths.
export function getDriveShareUrl(path: DriveItemRef, opts?: { chat?: string }): string {
    const url =
        getDriveItemUrl(path, opts) ??
        getDriveAppUrl(`shared/with-me?pid=${path.id}&uid=${path.ownerId}&mid=${path.mountId}`);
    return new URL(url, window.location.origin).href;
}
