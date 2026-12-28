import { expect, test } from 'bun:test';
import { float, readParts, row, table } from '../../../fixtures/ods';

const cellOf = (inside: string) => `<table:table-cell>${inside}</table:table-cell>`;
const frame = (inside: string) => `<draw:frame>${inside}</draw:frame>`;
const PICTURE = '<draw:image/>';

test.each([
    [
        'an object beside the rows, which holds a picture of itself',
        { body: table(`<table:shapes>${frame(`<draw:object/>${PICTURE}`)}</table:shapes>${row(float(1))}`) },
        { 'objects-dropped': 1 },
    ],
    [
        'pictures in a group',
        { body: table(row(cellOf(`<draw:g>${frame(PICTURE)}${frame(PICTURE)}</draw:g>`))) },
        { 'images-dropped': 2 },
    ],
    ['another program’s object', { body: table(row(cellOf(frame('<draw:object-ole/>')))) }, { 'objects-dropped': 1 }],
])('%s is counted', (_name, parts, counts) => {
    const { warnings } = readParts(parts);
    expect(Object.fromEntries(warnings.map((warning) => [warning.code, 'count' in warning && warning.count]))).toEqual(
        counts,
    );
});
