// The cap on one bulk request, which the app and the API share: a move, delete or label change of a selection in
// Mail, Contacts or Drive names at most this many ids, and the app sends a larger selection in turns of this many. A
// download can't go in turns, so Drive offers none for a larger selection.

export const MAX_BULK_IDS = 10_000;

// The failure a Drive bulk reports for a path the server itself could not change, so a client can tell a server fault
// from a refusal such as a name taken.
export const BULK_CHANGE_FAILED = 'The item could not be changed';
