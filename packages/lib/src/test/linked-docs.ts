// Two copies of one document that stand in for two tabs on it. A change that comes in from the other copy carries the
// origin 'peer', which countWrites leaves out.

import * as Y from 'yjs';

// Each hears the other's changes at once, through `deliver`, but for the edits made inside `apart`, which cross as one
// update each.
export function linkedDocs(deliver = (to: Y.Doc, update: Uint8Array) => Y.applyUpdate(to, update, 'peer')) {
    const [mine, theirs] = [new Y.Doc(), new Y.Doc()];
    let online = true;
    const send = (to: Y.Doc) => (update: Uint8Array, origin: unknown) => {
        if (online && origin !== 'peer') deliver(to, update);
    };
    mine.on('update', send(theirs));
    theirs.on('update', send(mine));
    const apart = (edits: () => void) => {
        online = false;
        edits();
        const [fromMine, fromTheirs] = [Y.encodeStateAsUpdate(mine), Y.encodeStateAsUpdate(theirs)];
        // Yjs tidies formats after an update, in a change of its own that has to cross too.
        online = true;
        Y.applyUpdate(theirs, fromMine, 'peer');
        Y.applyUpdate(mine, fromTheirs, 'peer');
    };
    return { mine, theirs, apart };
}
