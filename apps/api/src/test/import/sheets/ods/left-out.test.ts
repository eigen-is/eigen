import { expect, test } from 'bun:test';
import { cellStyle, float, readParts, row, table } from '../../../fixtures/ods';

const cellOf = (inside: string) => `<table:table-cell>${inside}</table:table-cell>`;
const frame = (inside: string) => `<draw:frame>${inside}</draw:frame>`;
const PICTURE = '<draw:image/>';
const link = '<text:p><text:a>site</text:a></text:p>';
const map = (style: string) => `<style:map style:condition="cell-content()&gt;5" style:apply-style-name="${style}"/>`;

test.each([
    ['a picture in a cell', { body: table(row(cellOf(frame(PICTURE)))) }, { 'images-dropped': 1 }],
    [
        'an object beside the rows, which holds a picture of itself',
        { body: table(`<table:shapes>${frame(`<draw:object/>${PICTURE}`)}</table:shapes>${row(float(1))}`) },
        { 'objects-dropped': 1 },
    ],
    [
        'a drawing in a group',
        { body: table(row(cellOf(`<draw:g>${frame(PICTURE)}${frame(PICTURE)}</draw:g>`))) },
        { 'images-dropped': 2 },
    ],
    ['another program’s object', { body: table(row(cellOf(frame('<draw:object-ole/>')))) }, { 'objects-dropped': 1 }],
    ['a link', { body: table(row(cellOf(link))) }, { 'links-dropped': 1 }],
    [
        'a validation',
        {
            body: `<table:content-validations><table:content-validation/></table:content-validations>${table(row(float(1)))}`,
        },
        { 'validations-dropped': 1 },
    ],
    [
        'a condition on the styles of two cells, and one no cell wears',
        {
            automatic: cellStyle('a', map('Bad')) + cellStyle('b', map('Bad')) + cellStyle('c', map('Good')),
            body: table(row(float(1, 'table:style-name="a"') + float(9, 'table:style-name="b"'))),
        },
        { 'conditional-formats-dropped': 1 },
    ],
    [
        'a color scale, and a condition its cells’ styles hold too',
        {
            automatic: cellStyle('a', map('Bad')),
            body: table(
                `${row(float(1, 'table:style-name="a"'))}<calcext:conditional-formats><calcext:conditional-format><calcext:condition/></calcext:conditional-format><calcext:conditional-format><calcext:color-scale/></calcext:conditional-format></calcext:conditional-formats>`,
            ),
        },
        { 'conditional-formats-dropped': 2 },
    ],
])('%s is counted', (_name, parts, counts) => {
    const { warnings } = readParts(parts);
    expect(Object.fromEntries(warnings.map((warning) => [warning.code, 'count' in warning && warning.count]))).toEqual(
        counts,
    );
});
