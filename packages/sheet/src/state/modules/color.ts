// The colors a formula's references wear: each reference in the editor and its box on the grid take the color of
// its place in the formula, so the two match at a glance.

const REFERENCE_COLORS = [
    '#c1232b',
    '#27727b',
    '#fcce10',
    '#e87c25',
    '#b5c334',
    '#fe8463',
    '#9bca63',
    '#fad860',
    '#f3a43b',
    '#60c0dd',
    '#d7504b',
    '#c6e579',
    '#f4e001',
    '#f0805a',
    '#26c0c0',
    '#c12e34',
    '#e6b600',
    '#0098d9',
    '#2b821d',
    '#005eaa',
    '#339ca8',
    '#cda819',
    '#32a487',
    '#3fb1e3',
    '#6be6c1',
    '#626c91',
    '#a0a7e6',
    '#c4ebad',
    '#96dee8',
];

// A formula with more references than colors starts the palette again.
export function rangeColor(rangeIndex: number): string {
    return REFERENCE_COLORS[rangeIndex % REFERENCE_COLORS.length];
}
