// What a Stickies board reads out of its Yjs doc beside its cards: the columns in order and the card ids each lists.
// The board's app and the API's preview both read a board in this shape.

export type ColumnItem = {
    id: string;
    title: string;
    taskIds: string[];
};

export type BoardData = {
    columns: Record<string, ColumnItem>;
    columnOrder: string[];
};
