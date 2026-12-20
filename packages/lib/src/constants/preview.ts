// What kind of preview a file gets from its mime and name, such as a text mode or an image the browser decodes itself,
// with the limits a preview keeps to. The API renders by it and every surface that offers a preview, such as Drive's
// details and quick look, asks it first, so both sides agree on what has one. Drive's inline editor opens what has a
// text preview from its bytes.

import type { DrivePath } from '../types/drive';
import {
    DRIVE_MIME_DOC,
    DRIVE_MIME_SHEETS,
    DRIVE_MIME_SLIDES,
    DRIVE_MIME_STICKIES,
    DRIVE_MIME_VECTOR,
} from '../types/drive';
import { CODE_EXTENSIONS, isIcsFile, isStructuredTextFile, isVCardFile } from '../types/file-kinds';

const CODE_MIMES = [
    'text/',
    'application/json',
    'application/javascript',
    'application/typescript',
    'application/xml',
    'application/x-yaml',
    'application/x-sh',
    'application/toml',
];

const EXIFTOOL_EXTENSIONS = new Set([
    '.cr2',
    '.cr3',
    '.nef',
    '.arw',
    '.dng',
    '.orf',
    '.rw2',
    '.raf',
    '.pef',
    '.srw',
    '.rwl',
    '.psd',
    '.psb',
    '.ai',
    '.heic',
    '.heif',
]);

// What a browser decodes in an <img> by itself; SVG included, an <img> never runs script.
export const BROWSER_IMAGE_MIMES = new Set([
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp',
    'image/avif',
    'image/bmp',
    'image/svg+xml',
]);

// What loose bytes render as; the other TextPreviewModes are collab documents rendered from Yjs.
export type BytesTextPreviewMode = 'markdown' | 'plaintext' | 'code';

export type TextPreviewMode =
    | BytesTextPreviewMode
    | 'eigendoc'
    | 'eigenslides'
    | 'eigensheets'
    | 'eigenvector'
    | 'eigenstickies';

// The box a canvas preview is composed at, in the 16:9 of Drive's details, which scale a preview from its own width.
// The height caps how far a tall, narrow drawing is magnified.
export const CANVAS_PREVIEW_WIDTH = 960;
export const CANVAS_PREVIEW_HEIGHT = 540;

// Above this a text preview is refused, Drive and mail alike: decode + highlight run on the API event loop per request.
export const TEXT_PREVIEW_MAX_BYTES = 1024 * 1024;

export function getExtension(fileName: string): string {
    const dot = fileName.lastIndexOf('.');
    return dot === -1 ? '' : fileName.slice(dot).toLowerCase();
}

// A mime is the sender's word, so loose bytes are only what their name and a plain text mime say.
export function getBytesTextPreviewMode(mimeType: string, fileName: string): BytesTextPreviewMode | null {
    if (isStructuredTextFile(mimeType, fileName)) return null;
    const ext = getExtension(fileName);
    if (mimeType === 'text/markdown' || ext === '.md' || ext === '.markdown') return 'markdown';
    if (mimeType === 'text/plain' || ext === '.txt') return 'plaintext';
    if (CODE_MIMES.some((prefix) => mimeType.startsWith(prefix))) return 'code';
    if (CODE_EXTENSIONS.has(ext)) return 'code';
    return null;
}

export function isInlineEditable(mimeType: string, name: string): boolean {
    return getBytesTextPreviewMode(mimeType, name) !== null;
}

// A binary file, such as an image or a PDF, opens in the preview lightbox instead.
export function isOpenable(path: DrivePath): boolean {
    return path.type !== 'file' || isInlineEditable(path.mimeType, path.name);
}

export function getTextPreviewMode(mimeType: string, fileName: string): TextPreviewMode | null {
    if (mimeType === DRIVE_MIME_DOC) return 'eigendoc';
    if (mimeType === DRIVE_MIME_SLIDES) return 'eigenslides';
    if (mimeType === DRIVE_MIME_SHEETS) return 'eigensheets';
    if (mimeType === DRIVE_MIME_VECTOR) return 'eigenvector';
    if (mimeType === DRIVE_MIME_STICKIES) return 'eigenstickies';
    return getBytesTextPreviewMode(mimeType, fileName);
}

// Which files content search indexes from their own bytes. A .vcf and an .ics have no text preview but hold text worth
// finding.
export function isSearchableTextFile(mimeType: string, fileName: string): boolean {
    if (isVCardFile(mimeType, fileName) || isIcsFile(mimeType, fileName)) return true;
    const mode = getTextPreviewMode(mimeType, fileName);
    return mode === 'markdown' || mode === 'plaintext' || mode === 'code';
}

export function isExiftoolExtension(fileName: string): boolean {
    return EXIFTOOL_EXTENSIONS.has(getExtension(fileName));
}
