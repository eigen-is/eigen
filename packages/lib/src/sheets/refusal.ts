// The error the workbook throws when it refuses a batch of ops whole, such as a format that would pass the style
// budget or a merge over another merge, and the keys that say why. A load answers with a key too, when a snapshot is
// over a limit or is no book at all. Tests and readers compare the stable key, never the text: the wording a person
// reads belongs to the writer that shows it.

export type RefusalKey =
    | 'too-many-cells'
    | 'too-many-formats'
    | 'too-much-text'
    | 'too-many-records'
    | 'too-many-sheets'
    | 'grid-end'
    | 'key-too-long'
    | 'merge-overlap'
    | 'merge-cut'
    | 'id-in-use'
    | 'last-sheet'
    | 'unreadable';

export class Refusal extends Error {
    public constructor(public readonly key: RefusalKey) {
        super(key);
    }
}
