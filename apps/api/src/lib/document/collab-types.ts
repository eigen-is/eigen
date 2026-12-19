// Which Eigen documents the server reads through their Yjs state, and the name a transform job gives each. A preview
// and the search index both look a file up here by the mime Drive stores, such as a doc's or a board's.

import {
    DRIVE_MIME_DOC,
    DRIVE_MIME_SHEETS,
    DRIVE_MIME_SLIDES,
    DRIVE_MIME_STICKIES,
    DRIVE_MIME_VECTOR,
} from '@workspace/lib/types/drive';
import type { CollabPreviewJob } from './transform/protocol';

export type CollabDocumentType = CollabPreviewJob['documentType'];

// Map, not Record: mimeType is document data — object lookup would resolve prototype keys.
export const COLLAB_DOCUMENT_TYPES = new Map<string, CollabDocumentType>([
    [DRIVE_MIME_DOC, 'eigendoc'],
    [DRIVE_MIME_SLIDES, 'eigenslides'],
    [DRIVE_MIME_SHEETS, 'eigensheets'],
    [DRIVE_MIME_VECTOR, 'eigenvector'],
    [DRIVE_MIME_STICKIES, 'eigenstickies'],
]);
