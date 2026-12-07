// What a route that acts on a list of ids answers. An id already gone is skipped, since what was asked for holds. One
// the server could not change is a failure with its reason, and the rest of the list still goes through.

export type BulkResult = { failed: { id: string; message: string }[] };
