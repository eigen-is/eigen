// Saving something to the user's disk: bytes the page holds, a URL the browser fetches itself, a response the page
// reads first, or the answer to a form, such as Drive's zip of a selection. Menus, toolbars and the export hooks call
// it. Browser-only, as it needs `document`, so the backend never imports this module.

import { useCallback, useState } from 'react';
import type { DrivePath } from '../types/drive';
import { getDriveDownloadUrl } from './api';
import { appErrorFrom, onMutationError } from './api-error';
import { isRecord } from './guards';

export function downloadBlob(blob: Blob, filename: string): void {
    const objectUrl = URL.createObjectURL(blob);
    triggerDownload(objectUrl, filename);
    URL.revokeObjectURL(objectUrl);
}

// For a download whose headers the caller reads, or that shows a spinner. A failure is toasted here, as no mutation
// carries it, and resolves to null.
export function useFileDownload(): {
    download: (url: string, fallbackName: string, init?: RequestInit) => Promise<Headers | null>;
    isDownloading: boolean;
} {
    const [isDownloading, setIsDownloading] = useState(false);

    const download = useCallback(async (url: string, fallbackName: string, init?: RequestInit) => {
        setIsDownloading(true);
        try {
            const response = await fetch(url, { ...init, credentials: 'include' });
            if (!response.ok) throw await appErrorFrom(response);
            const blob = await response.blob();
            downloadBlob(blob, filenameFromDisposition(response.headers.get('Content-Disposition'), fallbackName));
            return response.headers;
        } catch (e) {
            onMutationError(e);
            return null;
        } finally {
            setIsDownloading(false);
        }
    }, []);

    return { download, isDownloading };
}

// RFC 6266: `filename*` carries the real, percent-encoded name and wins over the ASCII-only `filename`
// our server sends beside it (contentDisposition writes both when the name has non-ASCII characters).
function filenameFromDisposition(header: string | null, fallback: string): string {
    if (!header) return fallback;
    const extended = header.match(/filename\*=[^']*'[^']*'([^;]+)/i);
    if (extended) return decodeURIComponent(extended[1].trim());
    const plain = header.match(/filename="([^"]*)"|filename=([^;]+)/i);
    return plain?.[1] || plain?.[2]?.trim() || fallback;
}

// With no filename the name is left to Content-Disposition, which a same-origin `download` attribute would overrule.
export function triggerDownload(url: string, filename = ''): void {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
}

// Posts the fields as a form into a hidden frame, so the browser saves the answer straight to disk, however big. A
// download loads nothing in the frame, so what does load there is a refusal.
export function submitDownload(url: string, fields: Record<string, string>, onRefused: (error: Error) => void): void {
    // A frame of its own: a second submit into the same one would cancel a download that has not begun.
    const frame = document.createElement('iframe');
    frame.name = `download-${crypto.randomUUID()}`;
    frame.hidden = true;
    frame.addEventListener('load', () => {
        const page = frame.contentDocument;
        // Some browsers also report the empty page a new frame starts with.
        if (page?.URL === 'about:blank') return;
        // Read first, since the page goes with its frame.
        const message = refusalIn(page) ?? 'The download could not start';
        frame.remove();
        onRefused(new Error(message));
    });

    const form = document.createElement('form');
    form.method = 'post';
    form.action = url;
    form.target = frame.name;
    for (const [name, value] of Object.entries(fields)) {
        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = name;
        input.value = value;
        form.append(input);
    }
    document.body.append(frame, form);
    form.submit();
    form.remove();
}

// The server's own words. A page of another origin, such as the API's in dev or the browser's own error page, can't be
// read, and a proxy's HTML page holds no message.
function refusalIn(page: Document | null): string | undefined {
    if (!page || page.contentType === 'text/html') return undefined;
    const text = page.body.textContent.trim();
    if (page.contentType !== 'application/json') return text || undefined;
    const value: unknown = JSON.parse(text);
    return isRecord(value) && typeof value.message === 'string' ? value.message : undefined;
}

// The file's original bytes, never the resized preview an embedded image renders from.
export function downloadDriveFile(path: DrivePath): void {
    triggerDownload(getDriveDownloadUrl(path.ownerId, path.mountId, path.id, path.updatedAt));
}
