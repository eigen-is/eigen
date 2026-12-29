// Counts the updates a tab makes to its own copy of a document from here on, for a test that links two copies and says
// which of them wrote. A change that comes in from the other copy carries the origin 'peer' and doesn't count.

import type * as Y from 'yjs';

export function countWrites(doc: Y.Doc): () => number {
    let writes = 0;
    doc.on('update', (_update: Uint8Array, origin: unknown) => {
        if (origin !== 'peer') writes++;
    });
    return () => writes;
}
