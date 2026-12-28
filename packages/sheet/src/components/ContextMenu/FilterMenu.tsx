// The popover a filtered column's header button opens: sort the filter's rows ascending or descending, and filter the
// column by color, by a condition or by its values, with a tree of dates for a date column. Apply hides the rows the
// choice leaves out, read from what the grid shows at Apply, and Clear filter takes the filter away.

import { Button } from '@workspace/ui/components/button';
import { Checkbox } from '@workspace/ui/components/checkbox';
import { Input } from '@workspace/ui/components/input';
import { OptionSelect } from '@workspace/ui/components/option-select';
import { Popover, PopoverAnchor, PopoverContent } from '@workspace/ui/components/popover';
import { cn } from '@workspace/ui/lib/utils';
// `difference` from the bare entry, not /compat: the compat one spreads its second array into call arguments, which
// passes V8's argument limit on a date with many rows.
import { difference } from 'es-toolkit';
import { debounce, omit, union, xor } from 'es-toolkit/compat';
import { ChevronDown, ChevronRight, Filter as FilterIcon } from 'lucide-react';
import type React from 'react';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { useCellEditorRefocus } from '../../hooks/useCellEditorRefocus';
import type { Context, FilterColor, FilterConditionName, FilterDate, FilterValue } from '../../state';
import {
    conditionHiddenRows,
    FILTER_CONDITION_ITEMS,
    filterConditionArity,
    getFilterColumnColors,
    getFilterColumnValues,
    SLOW_RULE_FILTER,
    shownFilterRect,
} from '../../state';
import { clearFilter, filterColumn, sortRange } from '../../state/writers/data';
import { saveEditThen } from '../../state/writers/typing';

type ColorKind = 'bgColors' | 'fcColors';

const menuItemClass =
    'relative flex cursor-default items-center rounded-sm px-2 py-1.5 text-sm outline-hidden select-none hover:bg-accent hover:text-accent-foreground';

const FilterValueItem: React.FC<{
    item: FilterValue;
    isChecked: (key: string) => boolean;
    onChange: (item: FilterValue, checked: boolean) => void;
    isItemVisible: (item: FilterValue) => boolean;
}> = ({ item, isChecked, onChange, isItemVisible }) => {
    const checked = isChecked(item.key);
    if (!isItemVisible(item)) return null;
    return (
        <label className="flex items-center gap-2 px-2 py-1 cursor-pointer hover:bg-accent rounded-sm text-sm">
            <Checkbox checked={checked} onCheckedChange={(v) => onChange(item, !!v)} />
            <span className="truncate">{item.text}</span>
            <span className="ml-auto text-xs text-muted-foreground">{`(${item.rows.length})`}</span>
        </label>
    );
};

const DateSelectTreeItem: React.FC<{
    item: FilterDate;
    depth?: number;
    initialExpand: (key: string) => boolean;
    onExpand: (key: string, expand: boolean) => void;
    isChecked: (key: string) => boolean;
    onChange: (data: FilterDate, checked: boolean) => void;
    isItemVisible: (item: FilterDate) => boolean;
}> = ({ item, depth = 0, initialExpand, onExpand, isChecked, onChange, isItemVisible }) => {
    const [expand, setExpand] = useState(initialExpand(item.key));
    const checked = isChecked(item.key);
    if (!isItemVisible(item)) return null;
    const hasChildren = item.children.length > 0;
    return (
        <div>
            <div
                className="flex items-center gap-2 px-2 py-1 cursor-pointer hover:bg-accent rounded-sm text-sm"
                style={{ paddingLeft: 8 + depth * 16 }}
                onClick={() => {
                    onExpand(item.key, !expand);
                    setExpand(!expand);
                }}
            >
                {/* The arrow is the keyboard stop that folds the row: its click bubbles up to the row's onClick. */}
                {hasChildren ? (
                    <button
                        type="button"
                        aria-label={`Toggle ${item.text}`}
                        aria-expanded={expand}
                        className="flex shrink-0 rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    >
                        {expand ? (
                            <ChevronDown className="size-3.5" aria-hidden="true" />
                        ) : (
                            <ChevronRight className="size-3.5" aria-hidden="true" />
                        )}
                    </button>
                ) : (
                    <span className="w-3.5 shrink-0" />
                )}
                <Checkbox
                    aria-label={item.text}
                    checked={checked}
                    onCheckedChange={(v) => onChange(item, !!v)}
                    onClick={(e) => e.stopPropagation()}
                />
                <span className="truncate">{item.text}</span>
                <span className="ml-auto text-xs text-muted-foreground">{`(${item.rows.length})`}</span>
            </div>
            {expand &&
                item.children.map((v) => (
                    <DateSelectTreeItem
                        key={v.key}
                        item={v}
                        depth={depth + 1}
                        initialExpand={initialExpand}
                        onExpand={onExpand}
                        isChecked={isChecked}
                        onChange={onChange}
                        isItemVisible={isItemVisible}
                    />
                ))}
        </div>
    );
};

const DateSelectTree: React.FC<{
    dates: FilterDate[];
    initialExpand: (key: string) => boolean;
    onExpand: (key: string, expand: boolean) => void;
    isChecked: (key: string) => boolean;
    onChange: (item: FilterDate, checked: boolean) => void;
    isItemVisible: (item: FilterDate) => boolean;
}> = ({ dates, initialExpand, onExpand, isChecked, onChange, isItemVisible }) => (
    <>
        {dates.map((v) => (
            <DateSelectTreeItem
                key={v.key}
                item={v}
                initialExpand={initialExpand}
                onExpand={onExpand}
                isChecked={isChecked}
                onChange={onChange}
                isItemVisible={isItemVisible}
            />
        ))}
    </>
);

const CONDITION_OPTIONS: { value: FilterConditionName | 'none'; label: string }[] = [
    { value: 'none', label: 'None' },
    ...FILTER_CONDITION_ITEMS.map(({ name, label }) => ({ value: name, label })),
];

// The condition the menu offers under a name, or none: a peer can store any name.
const conditionNamed = (name: string | undefined) =>
    FILTER_CONDITION_ITEMS.find((item) => item.name === name)?.name ?? 'none';

// Mounted only while open, so a closed menu reads nothing of the workbook.
export const FilterMenu: React.FC = () => {
    const menu = useWorkbook((c) => c.filterContextMenu);
    return menu ? <OpenFilterMenu filterContextMenu={menu} /> : null;
};

function OpenFilterMenu({ filterContextMenu }: { filterContextMenu: NonNullable<Context['filterContextMenu']> }) {
    const { getContext, setContext } = useContext(WorkbookContext);
    const refocusCellEditor = useCellEditorRefocus();
    const { col } = filterContextMenu;
    const book = useWorkbook((c) => c.book);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    const visibledatarow = useWorkbook((c) => c.visibledatarow);
    const visibledatacolumn = useWorkbook((c) => c.visibledatacolumn);
    const rules = useWorkbook((c) => c.rules);
    const [data, setData] = useState<{
        dates: FilterDate[];
        dateRowMap: Record<string, number[]>;
        values: FilterValue[];
        valueRowMap: Record<string, number[]>;
        flattenValues: string[];
    }>({
        dates: [],
        dateRowMap: {},
        values: [],
        valueRowMap: {},
        flattenValues: [],
    });
    const [datesUncheck, setDatesUncheck] = useState<string[]>([]);
    const [valuesUncheck, setValuesUncheck] = useState<string[]>([]);
    const dateTreeExpandState = useRef<Record<string, boolean>>({});
    const [showValues, setShowValues] = useState<string[]>([]);
    const [searchText, setSearchText] = useState('');
    const [filterColors, setFilterColors] = useState<{
        bgColors: FilterColor[];
        fcColors: FilterColor[];
        late: boolean;
    }>({ bgColors: [], fcColors: [], late: false });
    const [conditionExpanded, setConditionExpanded] = useState(false);
    const [conditionName, setConditionName] = useState<FilterConditionName | 'none'>('none');
    const [conditionValues, setConditionValues] = useState(['', '']);
    const [showSubMenu, setShowSubMenu] = useState(false);
    const subMenuCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Bridge the gap between the trigger and the portaled PopoverContent so the cursor
    // can cross the side-offset without unmounting the submenu.
    const openSubMenu = useCallback(() => {
        if (subMenuCloseTimer.current) clearTimeout(subMenuCloseTimer.current);
        setShowSubMenu(true);
    }, []);

    const closeSubMenu = useCallback(() => {
        if (subMenuCloseTimer.current) clearTimeout(subMenuCloseTimer.current);
        subMenuCloseTimer.current = setTimeout(() => setShowSubMenu(false), 120);
    }, []);

    const close = useCallback(() => {
        setContext((ctx) => {
            ctx.filterContextMenu = undefined;
        });
    }, [setContext]);

    const initialExpand = useCallback((key: string) => {
        const expand = dateTreeExpandState.current[key];
        if (expand == null) {
            dateTreeExpandState.current[key] = true;
            return true;
        }
        return expand;
    }, []);

    const onExpand = useCallback((key: string, expand: boolean) => {
        dateTreeExpandState.current[key] = expand;
    }, []);

    // Set-based membership: includes() per rendered value item turns large
    // distinct-value columns quadratic on every toggle or search keystroke.
    const valuesUncheckSet = useMemo(() => new Set(valuesUncheck), [valuesUncheck]);
    const showValuesSet = useMemo(() => new Set(showValues), [showValues]);

    const searchValues = useMemo(
        () =>
            debounce((text: string) => {
                setShowValues(data.flattenValues.filter((v) => v.toLowerCase().includes(text.toLowerCase())));
            }, 300),
        [data.flattenValues],
    );

    // Cancel a pending search when the column (and thus this debounce) changes or on
    // unmount, so a stale column's timer can't overwrite the new column's values.
    useEffect(() => searchValues.cancel, [searchValues]);

    const selectAll = useCallback(() => {
        setDatesUncheck([]);
        setValuesUncheck([]);
    }, []);

    const clearAll = useCallback(() => {
        setDatesUncheck(Object.keys(data.dateRowMap));
        setValuesUncheck(Object.keys(data.valueRowMap));
    }, [data.dateRowMap, data.valueRowMap]);

    const inverseSelect = useCallback(() => {
        setDatesUncheck((prev) => xor(prev, Object.keys(data.dateRowMap)));
        setValuesUncheck((prev) => xor(prev, Object.keys(data.valueRowMap)));
    }, [data.dateRowMap, data.valueRowMap]);

    const onColorSelectChange = useCallback((key: ColorKind, color: string, checked: boolean) => {
        setFilterColors((prev) => ({
            ...prev,
            [key]: prev[key].map((v) => (v.color === color ? { ...v, checked } : v)),
        }));
    }, []);

    // The rows below the header sort, by this column.
    const sortData = (ascending: boolean) => {
        saveEditThen(setContext, (ctx, _, derive) => {
            const menu = ctx.filterContextMenu;
            const rect = shownFilterRect(ctx);
            if (menu && rect) sortRange(ctx, derive, rect, [{ column: menu.col, ascending }], true);
        });
        close();
    };

    // A condition picked wins over the ticked values: one way of filtering a column, as in Google Sheets. The rows of
    // the values and colors are read again here, as a peer may have moved them since the menu opened.
    const applyFilter = () =>
        setContext((ctx, apply) => {
            const menu = ctx.filterContextMenu;
            const sheet = ctx.book.sheet(ctx.currentSheetId);
            const rect = shownFilterRect(ctx);
            ctx.filterContextMenu = undefined;
            if (!menu || !sheet || !rect) return;
            const [top, , bottom] = rect;
            if (conditionName === 'none') {
                const { valueRowMap, dateRowMap } = getFilterColumnValues(ctx, menu.col, top, bottom);
                const hidden = [
                    ...valuesUncheck.flatMap((key) => valueRowMap[key] ?? []),
                    ...datesUncheck.flatMap((day) => dateRowMap[day] ?? []),
                ];
                filterColumn(ctx, apply, menu.col, hidden);
            } else {
                const values = conditionValues.slice(0, filterConditionArity(conditionName));
                const condition = { name: conditionName, values };
                filterColumn(
                    ctx,
                    apply,
                    menu.col,
                    conditionHiddenRows(sheet, menu.col, top, bottom, condition),
                    condition,
                );
            }
        });

    const applyColors = () =>
        setContext((ctx, apply) => {
            const menu = ctx.filterContextMenu;
            const rect = shownFilterRect(ctx);
            ctx.filterContextMenu = undefined;
            if (!menu || !rect) return;
            const now = getFilterColumnColors(ctx, menu.col, rect[0], rect[2]);
            const hidden = (['bgColors', 'fcColors'] as const).flatMap((kind) => {
                const unticked = new Set(filterColors[kind].flatMap(({ checked, color }) => (checked ? [] : [color])));
                return now[kind].flatMap(({ color, rows }) => (unticked.has(color) ? rows : []));
            });
            filterColumn(ctx, apply, menu.col, hidden);
        });

    useEffect(() => {
        setSearchText('');
        setShowSubMenu(false);
        dateTreeExpandState.current = {};
        const menu = filterContextMenu;
        // The menu reads the workbook as it opens, not at each version.
        const opened = getContext();
        const sheet = opened.book.sheet(opened.currentSheetId);
        const rect = shownFilterRect(opened);
        if (!rect) return;
        const saved = [...(sheet?.records('filterColumn').values() ?? [])].find(({ column }) => column === menu.col);
        const listed = getFilterColumnValues(opened, menu.col, rect[0], rect[2]);
        setData(omit(listed, ['datesUncheck', 'valuesUncheck']));
        setDatesUncheck(listed.datesUncheck);
        setValuesUncheck(listed.valuesUncheck);
        setShowValues(listed.flattenValues);
        const savedCondition = saved?.condition;
        setConditionName(conditionNamed(savedCondition?.name));
        setConditionValues([savedCondition?.values[0] ?? '', savedCondition?.values[1] ?? '']);
        setConditionExpanded(savedCondition != null);
    }, [filterContextMenu, getContext]);

    // The colors are read again as a cell or a rule's answers change, so the menu offers them once they land.
    useEffect(() => {
        const rect = shownFilterRect({ book, currentSheetId, visibledatarow, visibledatacolumn });
        if (!rect) return;
        setFilterColors(getFilterColumnColors({ book, currentSheetId, rules }, col, rect[0], rect[2]));
    }, [col, book, currentSheetId, visibledatarow, visibledatacolumn, rules]);

    const arity = conditionName === 'none' ? 0 : filterConditionArity(conditionName);
    const valueNames = arity === 2 ? ['Value 1', 'Value 2'] : ['Value'];

    return (
        <Popover open onOpenChange={(open) => !open && close()}>
            <PopoverAnchor asChild>
                <div
                    style={{
                        position: 'fixed',
                        left: filterContextMenu.x,
                        top: filterContextMenu.y,
                        width: 0,
                        height: 0,
                        pointerEvents: 'none',
                    }}
                />
            </PopoverAnchor>
            <PopoverContent
                side="bottom"
                align="start"
                collisionPadding={8}
                className="flex w-auto min-w-96 flex-col p-1 text-sm"
                onCloseAutoFocus={refocusCellEditor}
                onContextMenu={(e) => e.stopPropagation()}
            >
                <button type="button" className={cn(menuItemClass, 'w-full')} onClick={() => sortData(true)}>
                    Ascending sort
                </button>
                <button type="button" className={cn(menuItemClass, 'w-full')} onClick={() => sortData(false)}>
                    Descending sort
                </button>
                <div className="h-px my-1 bg-border" />
                <Popover open={showSubMenu} onOpenChange={setShowSubMenu}>
                    <PopoverAnchor asChild>
                        <button
                            type="button"
                            className={cn(menuItemClass, 'w-full justify-between gap-2')}
                            onMouseEnter={openSubMenu}
                            onMouseLeave={closeSubMenu}
                            onClick={openSubMenu}
                        >
                            <span>Filter by color</span>
                            <ChevronRight className="size-3.5" aria-hidden="true" />
                        </button>
                    </PopoverAnchor>
                    <PopoverContent
                        side="right"
                        align="start"
                        sideOffset={4}
                        className="w-auto p-2 text-sm"
                        onMouseEnter={openSubMenu}
                        onMouseLeave={closeSubMenu}
                    >
                        {filterColors.late ? (
                            <div className="max-w-64 px-2 py-1 text-muted-foreground">{SLOW_RULE_FILTER}</div>
                        ) : filterColors.bgColors.length < 2 && filterColors.fcColors.length < 2 ? (
                            <div className="px-2 py-1 text-muted-foreground">This column contains only one color</div>
                        ) : (
                            <div className="space-y-2">
                                {(
                                    [
                                        {
                                            key: 'bgColors',
                                            title: 'Filter by cell color',
                                            colors: filterColors.bgColors,
                                        },
                                        {
                                            key: 'fcColors',
                                            title: 'Filter by font color',
                                            colors: filterColors.fcColors,
                                        },
                                    ] as const
                                ).map(({ key, title, colors }) =>
                                    colors.length > 1 ? (
                                        <div key={key}>
                                            <div className="px-1 py-1 text-xs text-muted-foreground">{title}</div>
                                            <div className="flex flex-col gap-1">
                                                {colors.map((v) => (
                                                    <label
                                                        key={v.color}
                                                        className="flex items-center gap-2 px-2 py-1 cursor-pointer hover:bg-accent rounded-sm"
                                                    >
                                                        <span
                                                            className="size-4 rounded border"
                                                            style={{ backgroundColor: v.color }}
                                                        />
                                                        <Checkbox
                                                            checked={v.checked}
                                                            onCheckedChange={(c) =>
                                                                onColorSelectChange(key, v.color, !!c)
                                                            }
                                                        />
                                                    </label>
                                                ))}
                                            </div>
                                        </div>
                                    ) : null,
                                )}
                                <Button size="sm" onClick={applyColors}>
                                    Apply
                                </Button>
                            </div>
                        )}
                    </PopoverContent>
                </Popover>
                <div className="h-px my-1 bg-border" />
                <div>
                    <button
                        type="button"
                        className={cn(menuItemClass, 'w-full justify-between gap-2')}
                        onClick={() => setConditionExpanded((prev) => !prev)}
                    >
                        <span>Filter by condition</span>
                        {conditionExpanded ? (
                            <ChevronDown className="size-3.5" aria-hidden="true" />
                        ) : (
                            <ChevronRight className="size-3.5" aria-hidden="true" />
                        )}
                    </button>
                    {conditionExpanded && (
                        <div className="px-2 pt-1 pb-1.5 space-y-1.5">
                            <OptionSelect
                                aria-label="Condition"
                                size="sm"
                                value={conditionName}
                                onChange={setConditionName}
                                options={CONDITION_OPTIONS}
                                className="w-full"
                            />
                            {valueNames.slice(0, arity).map((name, at) => (
                                <Input
                                    key={name}
                                    aria-label={name}
                                    className="h-8"
                                    placeholder="Enter filter value"
                                    value={conditionValues[at]}
                                    onKeyDown={(e) => e.stopPropagation()}
                                    onChange={(e) => setConditionValues(conditionValues.with(at, e.target.value))}
                                />
                            ))}
                        </div>
                    )}
                </div>
                <div className="h-px my-1 bg-border" />
                {/* min-h-0 lets this section absorb the popover's viewport clamp; only the list scrolls. */}
                <div className="mt-1 flex min-h-0 flex-col px-1">
                    <div className="flex items-center justify-between mb-1.5">
                        <div className="text-xs">
                            <button type="button" className="underline-offset-2 hover:underline" onClick={selectAll}>
                                Check all
                            </button>
                            {' - '}
                            <button type="button" className="underline-offset-2 hover:underline" onClick={clearAll}>
                                Clear
                            </button>
                            {' - '}
                            <button
                                type="button"
                                className="underline-offset-2 hover:underline"
                                onClick={inverseSelect}
                            >
                                Inverse
                            </button>
                        </div>
                        <FilterIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                    </div>
                    <Input
                        onKeyDown={(e) => e.stopPropagation()}
                        aria-label="Filter by values"
                        placeholder="Filter by values"
                        className="h-7 mb-1.5"
                        value={searchText}
                        onChange={(e) => {
                            setSearchText(e.target.value);
                            searchValues(e.target.value);
                        }}
                    />
                    <div className="min-h-0 overflow-y-auto">
                        <DateSelectTree
                            dates={data.dates}
                            onExpand={onExpand}
                            initialExpand={initialExpand}
                            isChecked={(key) => !datesUncheck.some((day) => day.startsWith(key))}
                            onChange={(item, checked) =>
                                setDatesUncheck((prev) =>
                                    checked ? difference(prev, item.dateValues) : union(prev, item.dateValues),
                                )
                            }
                            isItemVisible={(item) =>
                                showValues.length === data.flattenValues.length ||
                                showValues.some((shown) => shown.startsWith(item.key))
                            }
                        />
                        {data.values.map((v) => (
                            <FilterValueItem
                                key={v.key}
                                item={v}
                                isChecked={(key) => !valuesUncheckSet.has(key)}
                                onChange={(item, checked) =>
                                    setValuesUncheck((prev) =>
                                        checked ? prev.filter((v) => v !== item.key) : [...prev, item.key],
                                    )
                                }
                                isItemVisible={(item) =>
                                    showValues.length === data.flattenValues.length || showValuesSet.has(item.text)
                                }
                            />
                        ))}
                    </div>
                </div>
                <div className="h-px my-1 bg-border" />
                <div className="flex items-center justify-between px-1 py-1">
                    <Button variant="outline" size="sm" onClick={() => setContext(clearFilter)}>
                        Clear filter
                    </Button>
                    <div className="flex items-center gap-2">
                        <Button variant="outline" size="sm" onClick={close}>
                            Cancel
                        </Button>
                        <Button size="sm" onClick={applyFilter}>
                            Apply
                        </Button>
                    </div>
                </div>
            </PopoverContent>
        </Popover>
    );
}
