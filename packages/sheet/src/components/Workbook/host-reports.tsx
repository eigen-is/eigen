// What the workbook tells its host as it changes: the book after each change, the moved selection, the selected image
// or chart for the app's panels, and whether the grid may edit, which a changed right or loading state decides. A leaf
// that renders nothing, so a version that moves the selection or edits the book renders this and not the Workbook.

import { isSketchCapped, readChartSpec } from '@workspace/lib/charts';
import type { FloatingRecordItem } from '@workspace/lib/sheets';
import type { ChartRecord, ImageRecord } from '@workspace/lib/sheets/ops';
import { useContext, useEffect, useMemo } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import type { Book } from '../../engine/book/handle';
import { sheetNames } from '../../engine/book/handle';
import { resolveRangeChartData, seriesName } from '../../engine/chart-data';
import type { ChartPanelState, Context, Settings } from '../../state';
import { cancelNormalSelected, createFilterOptions } from '../../state';
import { mayEdit } from '../../state/session';

type Props = {
    onChange?: (book: Book, currentSheetId: string) => void;
    allowEdit: boolean;
    commentCards: Settings['commentCards'];
    aspectLocked: boolean;
};

// The image or chart the person selected on the current sheet, for the app's panels and the copy. A record keeps its
// reference while it is unchanged.
export function activeFloating(ctx: Pick<Context, 'activeObject' | 'book' | 'currentSheetId'>): {
    image?: Readonly<ImageRecord>;
    chart?: Readonly<ChartRecord>;
} {
    const { activeObject } = ctx;
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    return {
        image: activeObject?.kind === 'image' ? sheet?.records('image').get(activeObject.id) : undefined,
        chart: activeObject?.kind === 'chart' ? sheet?.records('chart').get(activeObject.id) : undefined,
    };
}

export function HostReports({ onChange, allowEdit, commentCards, aspectLocked }: Props) {
    const { setContext, refs } = useContext(WorkbookContext);
    const { hooks: hooksRef } = refs;
    const book = useWorkbook((c) => c.book);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    const selections = useWorkbook((c) => c.selections);
    const refusal = useWorkbook((c) => c.refusal);
    const activeId = useWorkbook((c) => c.activeObject?.id);
    const imageRecord = useWorkbook((c) => activeFloating(c).image);
    const chartRecord = useWorkbook((c) => activeFloating(c).chart);

    // A changed right, card color or aspect lock takes a new context, so the grid's controls, the corner mark and the
    // grips follow. A right taken mid-edit closes the edit, which could never be written.
    const editable = useWorkbook((c) => mayEdit(c, allowEdit));
    useEffect(() => {
        setContext((ctx) => {
            ctx.commentCards = commentCards;
            ctx.aspectLocked = aspectLocked;
            if (ctx.allowEdit === editable) return;
            ctx.allowEdit = editable;
            if (!editable) cancelNormalSelected(ctx);
            createFilterOptions(ctx);
        });
    }, [editable, commentCards, aspectLocked, setContext]);

    useEffect(() => {
        if (selections != null) hooksRef.current.afterSelectionChange?.(currentSheetId, selections[0]);
    }, [currentSheetId, selections, hooksRef]);

    // The item is memoized on the record, so the app's setState bails out when nothing moved.
    const activeItem = useMemo((): FloatingRecordItem | null => {
        if (activeId === undefined) return null;
        if (imageRecord) return { kind: 'image', id: activeId, object: imageRecord };
        if (chartRecord) return { kind: 'chart', id: activeId, object: chartRecord };
        return null;
    }, [activeId, imageRecord, chartRecord]);
    useEffect(() => {
        hooksRef.current.onActiveObjectChange?.(activeItem);
    }, [activeItem, hooksRef]);

    // Rebuilt on every sheet change while a chart is selected: a renamed sheet renames its data range,
    // and an edited cell its slices. Memoized, so the app's setState bails out when nothing changed.
    const chartPanel = useMemo((): ChartPanelState | null => {
        if (activeId === undefined || !chartRecord) return null;
        const { spec } = readChartSpec(chartRecord);
        const data = spec?.data;
        const resolved = data?.source === 'range' ? resolveRangeChartData(data, book) : data;
        return {
            id: activeId,
            chart: chartRecord,
            sheetId: currentSheetId,
            sheets: sheetNames(book),
            categories: typeof resolved === 'object' ? resolved.categories : [],
            seriesNames: data?.source === 'range' ? data.series.map((s) => seriesName(s.name, book)) : [],
            sketchCapped: spec !== null && typeof resolved === 'object' && isSketchCapped(spec, resolved),
        };
    }, [activeId, chartRecord, currentSheetId, book]);
    useEffect(() => {
        hooksRef.current.onChartPanelChange?.(chartPanel);
    }, [chartPanel, hooksRef]);

    useEffect(() => {
        if (refusal === undefined) onChange?.(book, currentSheetId);
    }, [book, currentSheetId, refusal, onChange]);

    return null;
}
