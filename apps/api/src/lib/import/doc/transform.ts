// A document file's import in the transform process: the format's reader makes the doc and its bands, and they become
// one Yjs update, as the editor leaves them on open. It runs there so neither the reader nor the conversion to Yjs
// blocks the event loop. The main thread commits the update and writes the images through Drive.

import type { Node } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';
import { fixTables, TableMap } from '@tiptap/pm/tables';
import { prosemirrorToYDoc, prosemirrorToYXmlFragment } from '@tiptap/y-tiptap';
import type { ImportFormat } from '@workspace/lib/types/drive-convert';
import * as Y from 'yjs';
import { ApiError } from '../../core/errors';
import { docSchema } from '../../document/doc-schema';
import type { DocImportJob, DocImportResult } from '../../document/transform/protocol';
import { toTransferableBuffer, toTransferableMedia } from '../../document/transform/protocol';
import { IMPORT_MESSAGES, importError } from '../messages';
import type { ReadDoc, ReadOptions } from './blocks';
import { readDocx } from './docx/from-docx';
import { readOdt } from './odt/from-odt';

const READERS: Record<ImportFormat<'eigendoc'>, (bytes: Uint8Array, options: ReadOptions) => ReadDoc> = {
    docx: readDocx,
    odt: readOdt,
};

export function importToEigendocUpdate(
    data: ArrayBuffer,
    job: Pick<DocImportJob, 'sourceFormat' | 'publicOrigin' | 'maxMediaBytes'>,
): DocImportResult {
    const { doc, bands, page, style, media, warnings } = READERS[job.sourceFormat](new Uint8Array(data), job);
    const { tooLarge } = IMPORT_MESSAGES[job.sourceFormat];
    let update: Uint8Array;
    try {
        // The bands ride in the update beside the body; the commit clears every root before it applies.
        const tempDoc = prosemirrorToYDoc(asOpened(doc, tooLarge), 'default');
        for (const [root, band] of Object.entries(bands))
            prosemirrorToYXmlFragment(asOpened(band, tooLarge), tempDoc.getXmlFragment(root));
        update = Y.encodeStateAsUpdate(tempDoc);
        tempDoc.destroy();
    } catch (error) {
        throw importError(error, job.sourceFormat);
    }

    return {
        update: toTransferableBuffer(update),
        page,
        style,
        images: toTransferableMedia(media),
        warnings,
    };
}

// fixTables' transaction keeps a copy of the table per repair, so a table's repairs are bounded before they run.
export const MAX_TABLE_REPAIRS = 10_000_000;

// The doc or band as its editor shows it on open, or the first click or edit in it also writes a change nobody made,
// twice when two people do so together: prosemirror-tables repairs a table the reader got wrong, and TrailingNode ends
// the doc in a paragraph.
export function asOpened(doc: Node, tooLarge: string): Node {
    eachTable(doc, (table, repairs) => {
        if (repairs * table.childCount > MAX_TABLE_REPAIRS) throw new ApiError(413, tooLarge);
    });
    const repaired = fixTables(EditorState.create({ doc }))?.doc ?? doc;
    // A repair can leave another for a second pass; the reader writes tables that need none, so one that would is refused.
    eachTable(repaired, (_table, repairs) => {
        if (repairs > 0) throw new ApiError(413, tooLarge);
    });
    const { paragraph } = docSchema().nodes;
    if (repaired.lastChild?.type === paragraph) return repaired;
    return repaired.copy(repaired.content.addToEnd(paragraph.create()));
}

function eachTable(doc: Node, visit: (table: Node, repairs: number) => void): void {
    doc.descendants((node) => {
        if (node.type.spec['tableRole'] === 'table') visit(node, TableMap.get(node).problems?.length ?? 0);
    });
}
