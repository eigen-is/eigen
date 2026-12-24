import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { createElement } = await import('react');
const { renderInDocument } = await import('@workspace/ui/test/render-in-document');
const { WorkbookStore, workbookStore } = await import('../workbook-store');
const { workbookRefs } = await import('../../../context');
const { HeaderSelection } = await import('../../../components/SheetOverlay/header-selection');
const { defaultContext } = await import('../../../state');

test.each([
    { axis: 'row', bandClass: 'sheet-row-header-selected' },
    { axis: 'column', bandClass: 'sheet-col-header-selected' },
] as const)(
    'selections that overlap or touch share one $axis band, and one apart has its own',
    async ({ axis, bandClass }) => {
        const edges = [10, 30, 60, 100, 150, 210, 280, 360];
        // Out of order: 2 to 3 and 3 to 4 overlap, 5 touches them, and 0 and 7 stand apart.
        const lines = [
            [7, 7],
            [3, 4],
            [0, 0],
            [5, 5],
            [2, 3],
        ];
        const store = workbookStore({
            ...defaultContext(workbookRefs()),
            visibledatarow: axis === 'row' ? edges : [20],
            visibledatacolumn: axis === 'row' ? [20] : edges,
            selections: lines.map((span) =>
                axis === 'row' ? { row: span, column: [0, 0] } : { row: [0, 0], column: span },
            ),
        });
        const { container } = await renderInDocument(
            createElement(WorkbookStore, { store }, createElement(HeaderSelection, { axis, thickness: 46 })),
        );
        const bands = [...container.querySelectorAll<HTMLElement>(`.${bandClass}`)].map(({ style }) =>
            axis === 'row' ? [style.top, style.height, style.width] : [style.left, style.width, style.height],
        );
        expect(bands).toEqual([
            ['0px', '9px', '46px'],
            ['30px', '179px', '46px'],
            ['280px', '79px', '46px'],
        ]);
    },
);
