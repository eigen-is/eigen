// A column's letters as a person reads them, such as A, Z and AA, and back: the grid's headers, search, sort and the
// chart's data dialog name a column by them.

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

// Base 26 with no zero digit: "A" is 0, "Z" 25 and "AA" 26.
export function columnLabelToIndex(label: string): number {
    let result = 0;
    for (const letter of label.toUpperCase()) result = result * LETTERS.length + LETTERS.indexOf(letter) + 1;
    return result - 1;
}

export function columnIndexToLabel(column: number): string {
    let result = '';
    for (let n = column; n >= 0; n = Math.floor(n / LETTERS.length) - 1) result = LETTERS[n % LETTERS.length] + result;
    return result;
}
