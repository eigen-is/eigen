// The cap on one bulk request, which the app and the API share: a move, delete or label change of a selection in
// Mail, Contacts or Drive names at most this many ids, and the app sends a larger selection in turns of this many.

export const MAX_BULK_IDS = 10_000;
