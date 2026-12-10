// Compares names as people read them, in the browser's own language, blind to case and accents and with the numbers
// in a name by value, so "émile" sorts beside "Emile" and "File 2" before "File 10". Every list that orders names this
// way, such as a Drive folder or a contact book, sorts with this one collator: building one is costly, and a
// localeCompare with options builds one on every call.

export const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
