import { describe, expect, test } from 'bun:test';
import type { Rect, SheetFields } from '@workspace/lib/sheets/ops';
import { float, readParts, row, table } from '../../../fixtures/ods';

const item = (name: string, value: string | number) =>
    `<config:config-item config:name="${name}">${value}</config:config-item>`;
const entry = (inside: string, name?: string) =>
    `<config:config-item-map-entry${name === undefined ? '' : ` config:name="${name}"`}>${inside}</config:config-item-map-entry>`;
const view = (sheets: string) =>
    entry(`<config:config-item-map-named config:name="Tables">${sheets}</config:config-item-map-named>`);
const settings = (views: string) => ({
    name: 'settings.xml',
    data: `<office:document-settings xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><office:settings><config:config-item-set config:name="ooo:configuration-settings"/><config:config-item-set config:name="ooo:view-settings"><config:config-item-map-indexed config:name="Views">${views}</config:config-item-map-indexed></config:config-item-set></office:settings></office:document-settings>`,
});

describe('the view of a sheet', () => {
    const fieldsOf = (files: { name: string; data: string }[]) => {
        const [sheet] = readParts({ body: table(row(float(1))), files }).sheets;
        const { grid, frozenRows, frozenColumns } = sheet.fields;
        const held: Partial<SheetFields> = { grid, frozenRows, frozenColumns };
        return held;
    };

    test.each<[string, string, Partial<SheetFields>]>([
        ['rows', item('VerticalSplitMode', 2) + item('VerticalSplitPosition', 3), { frozenRows: 3 }],
        ['columns', item('HorizontalSplitMode', 2) + item('HorizontalSplitPosition', 1), { frozenColumns: 1 }],
        ['a split that scrolls', item('VerticalSplitMode', 1) + item('VerticalSplitPosition', 3000), {}],
        ['none', item('VerticalSplitMode', 2) + item('VerticalSplitPosition', 0), {}],
        ['words', item('VerticalSplitMode', 2) + item('VerticalSplitPosition', 'some'), {}],
        [
            'rows past the last',
            item('VerticalSplitMode', 2) + item('VerticalSplitPosition', 9_999_999),
            { frozenRows: 1_048_576 },
        ],
        ['no grid', item('ShowGrid', 'false'), { grid: 0 }],
        ['a grid', item('ShowGrid', 'true'), {}],
    ])('%s', (_name, items, expected) => {
        expect(fieldsOf([settings(view(entry(items, 'Sheet')))])).toEqual(expected);
    });

    test('is the first of the file’s, and its own sheet’s', () => {
        const other = view(entry(item('ShowGrid', 'false'), 'Sheet'));
        expect(fieldsOf([settings(view(entry(item('ShowGrid', 'false'), 'Other')) + other)])).toEqual({});
    });

    test('damaged settings cost the view alone', () => {
        expect(fieldsOf([{ name: 'settings.xml', data: '<broken' }])).toEqual({});
    });
});

test('a tab’s color', () => {
    const style = (name: string, color: string) =>
        `<style:style style:name="${name}" style:family="table"><style:table-properties table:tab-color="${color}"/></style:style>`;
    const sheet = (name: string) => table(row(float(1)), name, ` table:style-name="${name}"`);
    const { sheets } = readParts({
        automatic: `${style('a', '#c00000')}${style('b', 'red')}`,
        body: sheet('a') + sheet('b'),
    });
    expect(sheets.map(({ fields }) => fields.color)).toEqual(['#C00000', undefined]);
});

describe('a filter', () => {
    const range = (address: string, attributes = 'table:display-filter-buttons="true"') =>
        `<table:database-range table:target-range-address="${address}" ${attributes}/>`;
    const filterOf = (...ranges: string[]) => {
        const body = `${table(row(float(1)), 'My Sheet')}<table:database-ranges>${ranges.join('')}</table:database-ranges>`;
        const [{ records }] = readParts({ body }).sheets;
        return Object.values(records.filter ?? {}).map(({ rect }) => rect);
    };
    const named = 'table:name="Table1" table:display-filter-buttons="true"';

    test.each<[string, string[], Rect[]]>([
        ['as Excel writes one', [range("'My Sheet'.A4:'My Sheet'.C9")], [[3, 0, 8, 2]]],
        [
            'as LibreOffice writes one',
            [
                range(
                    "'My Sheet'.A4:'My Sheet'.C9",
                    'table:name="__Anonymous_Sheet_DB__0" table:display-filter-buttons="true"',
                ),
            ],
            [[3, 0, 8, 2]],
        ],
        ['one without buttons', [range("'My Sheet'.A4:'My Sheet'.C9", '')], []],
        ['one of a sheet that is gone', [range('Gone.A4:Gone.C9')], []],
        ['one that names no cells', [range('')], []],
        [
            'the sheet’s own before a table’s',
            [range("'My Sheet'.A1:'My Sheet'.B2", named), range("'My Sheet'.D1:'My Sheet'.E2")],
            [[0, 3, 1, 4]],
        ],
        ['a table’s, where the sheet has none', [range("'My Sheet'.A1:'My Sheet'.B2", named)], [[0, 0, 1, 1]]],
    ])('%s', (_name, ranges, rects) => {
        expect(filterOf(...ranges)).toEqual(rects);
    });
});
