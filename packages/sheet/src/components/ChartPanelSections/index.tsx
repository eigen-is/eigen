// The selected sheet chart's panel sections, with Google's Setup inside the Chart section: what the app's properties
// panel shows for a chart. Every spec edit is a change the workbook applies onto the chart as it then stores it.

import { holdsUnknownChartData, readChartLook, readChartSpec } from '@workspace/lib/charts';
import { columnIndexToLabel } from '@workspace/lib/sheets';
import type { ChartLook, ChartSpecChange, RangeChartData } from '@workspace/lib/types/chart';
import { ChartSections, NEWER_CHART_DATA_NOTICE } from '@workspace/ui/components/charts';
import { FieldError } from '@workspace/ui/components/field';
import { Input } from '@workspace/ui/components/input';
import { PropertyCheckbox, PropertyRow, useHeldGesture } from '@workspace/ui/components/properties-panel';
import type { RefObject } from 'react';
import { useId, useState } from 'react';
import { rowIndexToLabel } from '../../engine/a1-notation';
import type { ChartRange } from '../../engine/chart-range';
import {
    CHART_RANGE_REFUSALS,
    chartRangeChange,
    chartRangeData,
    chartRangeOf,
    chartRangeText,
    parseChartRangeText,
} from '../../engine/chart-range';
import type { ChartPanelState } from '../../state';
import type { WorkbookInstance } from '../Workbook';

type ChartPanelSectionsProps = {
    panel: ChartPanelState;
    workbook: RefObject<WorkbookInstance | null>;
};

// Setup sits inside the Chart section, where an inline chart has Edit data. The host's PropertyGestureContext makes
// a typed field one undo step.
export function ChartPanelSections({ panel, workbook }: ChartPanelSectionsProps) {
    const { stored, spec } = readChartSpec(panel.chart);
    if (!spec) return null;
    const { data } = spec;
    const write = (change: ChartSpecChange) => workbook.current?.setChartSpec(panel.id, change);
    const writeLook = (patch: Partial<ChartLook>) => workbook.current?.setChartLook(panel.id, patch);
    return (
        <ChartSections
            spec={spec}
            stored={stored}
            onChange={write}
            look={readChartLook(panel.chart)}
            onLookChange={writeLook}
            sketchCapped={panel.sketchCapped}
            categories={panel.categories}
            seriesNames={panel.seriesNames}
        >
            {data.source === 'range' && (
                <DataRangeRows
                    panel={panel}
                    data={data}
                    readOnly={holdsUnknownChartData(stored, spec)}
                    workbook={workbook}
                    onChange={write}
                />
            )}
        </ChartSections>
    );
}

type DataRangeRowsProps = ChartPanelSectionsProps & {
    data: RangeChartData;
    readOnly: boolean;
    onChange: (change: ChartSpecChange) => void;
};

// Data holding a key this build doesn't know is shown, not set up again, as Edit data shows it: rebuilt values would
// fall out of step with a newer build's array beside them.
function DataRangeRows({ panel, data, readOnly, workbook, onChange }: DataRangeRowsProps) {
    const { id, sheets, sheetId } = panel;
    const range = chartRangeOf(data);
    const text = range ? chartRangeText(range.ref, sheets, sheetId) : '';
    // Only a typed range is a draft, with the range it started from: a field left as it was follows the chart.
    const [draft, setDraft] = useState<{ text: string; base: string } | null>(null);
    const { undoKey } = useHeldGesture();
    const [error, setError] = useState<string | null>(null);
    const errorId = useId();

    const endEdit = () => {
        setDraft(null);
        setError(null);
    };
    const commit = () => {
        if (draft === null || draft.text.trim() === draft.base) return endEdit();
        const ref = parseChartRangeText(draft.text, sheets, sheetId);
        if (!ref) return setError('Enter a range such as A1:D10');
        const refusal = workbook.current?.setChartDataRange(id, ref);
        if (refusal) return setError(CHART_RANGE_REFUSALS[refusal]);
        endEdit();
    };

    // The three toggles re-derive the refs from the same block, each series keeping its id and style.
    const setup = (patch: Partial<ChartRange>) => {
        if (!range) return;
        const next = chartRangeData({ ...range, ...patch }, data);
        if (next) onChange(chartRangeChange(next));
    };

    const firstRow = range ? rowIndexToLabel(range.ref.row[0]) : '1';
    const firstColumn = range ? columnIndexToLabel(range.ref.column[0]) : 'A';
    const inRows = range?.seriesInRows === true;
    const toggles: { label: string; checked: boolean; patch: (checked: boolean) => Partial<ChartRange> }[] = [
        { label: 'Switch rows/columns', checked: inRows, patch: (checked) => ({ seriesInRows: checked }) },
        inRows
            ? {
                  label: `Use column ${firstColumn} as headers`,
                  checked: range?.headerColumn === true,
                  patch: (checked) => ({ headerColumn: checked }),
              }
            : {
                  label: `Use row ${firstRow} as headers`,
                  checked: range?.headerRow === true,
                  patch: (checked) => ({ headerRow: checked }),
              },
        inRows
            ? {
                  label: `Use row ${firstRow} as labels`,
                  checked: range?.headerRow === true,
                  patch: (checked) => ({ headerRow: checked }),
              }
            : {
                  label: `Use column ${firstColumn} as labels`,
                  checked: range?.headerColumn === true,
                  patch: (checked) => ({ headerColumn: checked }),
              },
    ];

    return (
        <>
            <PropertyRow label="Data range">
                <Input
                    className="h-7 text-xs"
                    aria-label="Data range"
                    aria-invalid={error !== null}
                    aria-describedby={error ? errorId : undefined}
                    disabled={readOnly}
                    value={draft?.text ?? text}
                    placeholder="A1:D10"
                    onChange={(e) => setDraft({ text: e.target.value, base: draft?.base ?? text })}
                    onKeyDown={(e) => {
                        // With a draft ⌘Z is the browser's, else the workbook's.
                        if (draft === null && undoKey(e)) return;
                        if (e.key === 'Enter') commit();
                        if (e.key === 'Escape') endEdit();
                    }}
                    onBlur={() => {
                        commit();
                        setDraft(null);
                    }}
                />
            </PropertyRow>
            {error && (
                <FieldError id={errorId} className="text-xs">
                    {error}
                </FieldError>
            )}
            {readOnly && <p className="text-xs text-muted-foreground">{NEWER_CHART_DATA_NOTICE}</p>}
            {toggles.map(({ label, checked, patch }) => (
                <PropertyCheckbox
                    key={label}
                    label={label}
                    checked={checked}
                    disabled={!range || readOnly}
                    onCheckedChange={(next) => setup(patch(next))}
                />
            ))}
        </>
    );
}
