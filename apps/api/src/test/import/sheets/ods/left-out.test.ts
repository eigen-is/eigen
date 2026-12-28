import { expect, test } from 'bun:test';
import { float, readParts, row, table } from '../../../fixtures/ods';

const cellOf = (inside: string) => `<table:table-cell>${inside}</table:table-cell>`;
const frame = (inside: string) => `<draw:frame>${inside}</draw:frame>`;
const PICTURE = '<draw:image/>';
const graphic = (name: string, properties: string) =>
    `<style:style style:name="${name}" style:family="graphic"><style:graphic-properties ${properties}/></style:style>`;
const UNPAINTED = graphic('bare', 'draw:fill="none" draw:stroke="none"');
const NOTE = '<draw:text-box><text:p>Provisional</text:p></draw:text-box>';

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
    [
        'a text box over the rows, and one with a fill alone',
        {
            body: table(
                `<table:shapes>${frame(NOTE)}<draw:frame draw:style-name="blue"><draw:text-box/></draw:frame></table:shapes>${row(float(1))}`,
            ),
            automatic: graphic('blue', 'draw:fill="solid" draw:fill-color="#0000ff"'),
        },
        { 'shapes-dropped': 2 },
    ],
    [
        'a shape, a line and a form’s button in a cell or a group',
        { body: table(row(cellOf('<draw:custom-shape/><draw:g><draw:line/><draw:control/></draw:g>'))) },
        { 'shapes-dropped': 3 },
    ],
    [
        'a shape with a text and no paint',
        {
            body: table(row(cellOf('<draw:rect draw:style-name="bare"><text:p>Note</text:p></draw:rect>'))),
            automatic: UNPAINTED,
        },
        { 'shapes-dropped': 1 },
    ],
])('%s is counted', (_name, parts, counts) => {
    const { warnings } = readParts(parts);
    expect(Object.fromEntries(warnings.map((warning) => [warning.code, 'count' in warning && warning.count]))).toEqual(
        counts,
    );
});

test('a shape that shows nothing and a comment are not counted', () => {
    const empty = `<draw:rect draw:style-name="bare"/>${frame('<draw:text-box><text:p/></draw:text-box>')}`;
    const comment = '<office:annotation draw:style-name="note"><text:p>Why?</text:p></office:annotation>';
    const { warnings } = readParts({ body: table(row(cellOf(`${empty}${comment}`))), automatic: UNPAINTED });
    expect(warnings).toEqual([]);
});
