// Compares names as people read them, in the browser's own language and blind to case and accents, so "émile"
// sorts beside "Emile". Every list that orders names this way, such as a Drive folder or a contact book, sorts with
// this one collator: building one is costly, and a localeCompare with options builds one on every call.

export const nameCollator = new Intl.Collator(undefined, { sensitivity: 'base' });
