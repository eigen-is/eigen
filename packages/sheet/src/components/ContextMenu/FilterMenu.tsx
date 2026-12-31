// The popover a filtered column's header button opens: it sorts the rows the filter shows, and filters the column by
// color, by a condition or by its values, with a tree of dates. Apply reads the column again: a condition works out
// all its rows anew, while values and colors take only the ticks the user changed, so the rest stays as it is. Under a
// search, a tick, Check all, Clear and Inverse change only what it found, and Apply still takes every change.

import { EIGEN_COLORS } from '@workspace/lib/constants/colors';
import { useDebouncedValue } from '@workspace/lib/use-debounced-value';
import { Button } from '@workspace/ui/components/button';
import { Checkbox } from '@workspace/ui/components/checkbox';
import { Input } from '@workspace/ui/components/input';
import { DEFAULT_COLORS } from '@workspace/ui/components/media';
import { OptionSelect } from '@workspace/ui/components/option-select';
import { Popover, PopoverAnchor, PopoverContent } from '@workspace/ui/components/popover';
import { cn } from '@workspace/ui/lib/utils';
import { partition, sumBy } from 'es-toolkit';
import { ChevronDown, ChevronRight, Filter as FilterIcon } from 'lucide-react';
import type React from 'react';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { useCellEditorRefocus } from '../../hooks/useCellEditorRefocus';
import type { Context, FilterConditionName, FilterDateNode, FilterEntry, FilterValue } from '../../state';
import {
    conditionHiddenRows,
    dateTree,
    FILTER_CONDITION_ITEMS,
    filterConditionArity,
    foundEntries,
    getFilterColumnColors,
    getFilterColumnValues,
    rowsToHide,
    SLOW_RULE_FILTER,
    shownFilterRect,
} from '../../state';
import { clearFilter, filterColumn, sortRange } from '../../state/writers/data';

const SEARCH_DELAY_MS = 300;

// The color picker's own names, and the palette's for the steps the picker leaves out.
const COLOR_NAMES: ReadonlyMap<string, string> = new Map(
    [...EIGEN_COLORS, ...DEFAULT_COLORS].flat().map(({ value, label }) => [value, label]),
);

type Tick = FilterEntry['tick'];

const menuItemClass =
    'relative flex cursor-default items-center rounded-sm px-2 py-1.5 text-sm outline-hidden select-none hover:bg-accent hover:text-accent-foreground';

const FilterValueItem: React.FC<{
    item: FilterValue;
    tick: Tick;
    onChange: (checked: boolean) => void;
}> = ({ item, tick, onChange }) => (
    <label className="flex items-center gap-2 px-2 py-1 cursor-pointer hover:bg-accent rounded-sm text-sm">
        <Checkbox checked={tick} onCheckedChange={(v) => onChange(!!v)} />
        <span className="truncate">{item.text}</span>
        <span className="ml-auto text-xs text-muted-foreground">{`(${item.rows.length})`}</span>
    </label>
);

const DateSelectTreeItem: React.FC<{
    item: FilterDateNode;
    depth?: number;
    folded: ReadonlySet<string>;
    onToggle: (key: string) => void;
    tickOf: (day: FilterEntry) => Tick;
    onChange: (days: readonly FilterEntry[], checked: boolean) => void;
}> = ({ item, depth = 0, folded, onToggle, tickOf, onChange }) => {
    const open = !folded.has(item.key);
    const [tick, ...others] = new Set(item.days.map(tickOf));
    return (
        <div>
            <div
                className="flex items-center gap-2 px-2 py-1 cursor-pointer hover:bg-accent rounded-sm text-sm"
                style={{ paddingLeft: 8 + depth * 16 }}
                onClick={() => onToggle(item.key)}
            >
                {/* The arrow is the keyboard stop that folds the row: its click bubbles up to the row's onClick. */}
                {item.children.length > 0 ? (
                    <button
                        type="button"
                        aria-label={`Toggle ${item.text}`}
                        aria-expanded={open}
                        className="flex shrink-0 rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    >
                        {open ? (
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
                    checked={others.length > 0 ? 'indeterminate' : tick}
                    onCheckedChange={(v) => onChange(item.days, !!v)}
                    onClick={(e) => e.stopPropagation()}
                />
                <span className="truncate">{item.text}</span>
                <span className="ml-auto text-xs text-muted-foreground">
                    {`(${sumBy(item.days, ({ rows }) => rows.length)})`}
                </span>
            </div>
            {open &&
                item.children.map((child) => (
                    <DateSelectTreeItem
                        key={child.key}
                        item={child}
                        depth={depth + 1}
                        folded={folded}
                        onToggle={onToggle}
                        tickOf={tickOf}
                        onChange={onChange}
                    />
                ))}
        </div>
    );
};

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
    const { getContext, setContext, saveThen } = useContext(WorkbookContext);
    const refocusCellEditor = useCellEditorRefocus();
    const { col } = filterContextMenu;
    const book = useWorkbook((c) => c.book);
    const currentSheetId = useWorkbook((c) => c.currentSheetId);
    const visibledatarow = useWorkbook((c) => c.visibledatarow);
    const visibledatacolumn = useWorkbook((c) => c.visibledatacolumn);
    const rules = useWorkbook((c) => c.rules);
    const [data, setData] = useState<ReturnType<typeof getFilterColumnValues>>({ values: [], days: [], hidden: [] });
    // Only what the user ticked or unticked, by the entry's key; any other entry shows its tick as read.
    const [changed, setChanged] = useState<ReadonlyMap<string, boolean>>(new Map());
    const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
    const [searchText, setSearchText] = useState('');
    const query = useDebouncedValue(searchText, SEARCH_DELAY_MS);
    const [filterColors, setFilterColors] = useState<ReturnType<typeof getFilterColumnColors>>({
        bgColors: [],
        fcColors: [],
        hidden: [],
        late: false,
    });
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

    const found = useMemo(() => foundEntries(data, query), [data, query]);
    const tree = useMemo(() => dateTree(found.days), [found]);
    const colorLists = [
        { title: 'Filter by cell color', colors: filterColors.bgColors },
        { title: 'Filter by font color', colors: filterColors.fcColors },
    ].filter(({ colors }) => colors.length > 0);
    const tickOf = ({ key, tick }: FilterEntry): Tick => changed.get(key) ?? tick;

    const change = (entries: readonly FilterEntry[], checked: boolean) =>
        setChanged((prev) => new Map([...prev, ...entries.map(({ key }): [string, boolean] => [key, checked])]));

    const toggleFold = (key: string) => setFolded((prev) => prev.symmetricDifference(new Set([key])));

    // What is typed now, which the list shows only after the delay.
    const foundNow = () => {
        const { values, days } = foundEntries(data, searchText);
        return [...values, ...days];
    };

    const inverse = () => {
        const [ticked, others] = partition(foundNow(), (entry) => tickOf(entry) === true);
        change(ticked, false);
        change(others, true);
    };

    // The rows below the header sort, by this column.
    const sortData = (ascending: boolean) => {
        saveThen((ctx, _, derive) => {
            const menu = ctx.filterContextMenu;
            const rect = shownFilterRect(ctx);
            if (menu && rect) sortRange(ctx, derive, rect, [{ column: menu.col, ascending }], true);
        });
        close();
    };

    // A condition picked wins over the ticked values: one way of filtering a column, as in Google Sheets. The rows of
    // the values and colors are read again here, as a peer may have moved them since the menu opened.
    const applyFilter = () => {
        saveThen((ctx, apply) => {
            const menu = ctx.filterContextMenu;
            const sheet = ctx.book.sheet(ctx.currentSheetId);
            const rect = shownFilterRect(ctx);
            if (!menu || !sheet || !rect) return;
            const [top, , bottom] = rect;
            if (conditionName === 'none') {
                const { values, days, hidden } = getFilterColumnValues(ctx, menu.col, top, bottom);
                filterColumn(ctx, apply, menu.col, rowsToHide([...values, ...days], hidden, changed));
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
        close();
    };

    const applyColors = () => {
        saveThen((ctx, apply) => {
            const menu = ctx.filterContextMenu;
            const rect = shownFilterRect(ctx);
            if (!menu || !rect) return;
            const now = getFilterColumnColors(ctx, menu.col, rect[0], rect[2]);
            if (now.late) {
                ctx.warning = SLOW_RULE_FILTER;
                return;
            }
            filterColumn(ctx, apply, menu.col, rowsToHide([...now.bgColors, ...now.fcColors], now.hidden, changed));
        });
        close();
    };

    useEffect(() => {
        setSearchText('');
        setShowSubMenu(false);
        setChanged(new Map());
        setFolded(new Set());
        // The menu reads the workbook as it opens, not at each version.
        const opened = getContext();
        const sheet = opened.book.sheet(opened.currentSheetId);
        const rect = shownFilterRect(opened);
        if (!rect) return;
        const columns = [...(sheet?.records('filterColumn').values() ?? [])];
        const savedCondition = columns.find(({ column }) => column === filterContextMenu.col)?.condition;
        setData(getFilterColumnValues(opened, filterContextMenu.col, rect[0], rect[2]));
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
                        ) : colorLists.length === 0 ? (
                            <div className="px-2 py-1 text-muted-foreground">This column contains only one color</div>
                        ) : (
                            <div className="space-y-2">
                                {colorLists.map(({ title, colors }) => (
                                    <div key={title}>
                                        <div className="px-1 py-1 text-xs text-muted-foreground">{title}</div>
                                        <div className="flex flex-col gap-1">
                                            {colors.map((v) => (
                                                <label
                                                    key={v.key}
                                                    className="flex items-center gap-2 px-2 py-1 cursor-pointer hover:bg-accent rounded-sm"
                                                >
                                                    <span
                                                        className="size-4 rounded border"
                                                        style={{ backgroundColor: v.color }}
                                                    />
                                                    <Checkbox
                                                        aria-label={COLOR_NAMES.get(v.color) ?? v.color}
                                                        checked={tickOf(v)}
                                                        onCheckedChange={(c) => change([v], !!c)}
                                                    />
                                                </label>
                                            ))}
                                        </div>
                                    </div>
                                ))}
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
                            <button
                                type="button"
                                className="underline-offset-2 hover:underline"
                                onClick={() => change(foundNow(), true)}
                            >
                                Check all
                            </button>
                            {' - '}
                            <button
                                type="button"
                                className="underline-offset-2 hover:underline"
                                onClick={() => change(foundNow(), false)}
                            >
                                Clear
                            </button>
                            {' - '}
                            <button type="button" className="underline-offset-2 hover:underline" onClick={inverse}>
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
                        onChange={(e) => setSearchText(e.target.value)}
                    />
                    <div className="min-h-0 overflow-y-auto">
                        {tree.map((year) => (
                            <DateSelectTreeItem
                                key={year.key}
                                item={year}
                                folded={folded}
                                onToggle={toggleFold}
                                tickOf={tickOf}
                                onChange={change}
                            />
                        ))}
                        {found.values.map((v) => (
                            <FilterValueItem
                                key={v.key}
                                item={v}
                                tick={tickOf(v)}
                                onChange={(checked) => change([v], checked)}
                            />
                        ))}
                    </div>
                </div>
                <div className="h-px my-1 bg-border" />
                <div className="flex items-center justify-between px-1 py-1">
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                            saveThen(clearFilter);
                            close();
                        }}
                    >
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
