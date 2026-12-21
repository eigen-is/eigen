// The rules of one kind on the current sheet, the rule that wins a cell first, each a row with its swatch, what it says
// and its ranges. A row on the selected cells is marked, and the first of them scrolls into view as the selection
// changes. Pointing at a row outlines its ranges on the grid, and a click scrolls to them and opens the rule. A row's
// buttons move the rule or delete it, and the focus then goes to a row that is still there.

import type { Rect } from '@workspace/lib/sheets/ops';
import { meets } from '@workspace/lib/sheets/rect';
import { Button } from '@workspace/ui/components/button';
import { EmptyState } from '@workspace/ui/components/layout/app';
import { cn, HOVER_REVEAL_CLASS } from '@workspace/ui/lib/utils';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import type { Book } from '../../engine/book/handle';
import { useRuleOutline } from '../../hooks/useRuleOutline';
import type { RulesKind } from '../../state';
import { centerCellInView, rangesText, selectedRanges, selectionText } from '../../state';
import type { Recipe } from '../../state/session';
import { reachView } from '../../state/view';
import { deleteRules, moveRule } from '../../state/writers/rules';
import { RowButton } from './row-button';
import { describeRule, describeValidation, RuleSwatch, ValidationSwatch } from './rule-summary';

type ListedRule = { id: string; ranges: readonly Rect[]; summary: string; swatch: ReactNode };

type RuleListProps = {
    kind: RulesKind;
    // The rule whose row takes the focus as the list mounts, or the first row when the rule is not here.
    focusId?: string;
    onOpen: (id: string) => void;
    onAdd: () => void;
};

export function RuleList({ kind, focusId, onOpen, onAdd }: RuleListProps) {
    const { getContext, setContext } = useContext(WorkbookContext);
    const book = useWorkbook((c) => c.book);
    const sheetId = useWorkbook((c) => c.currentSheetId);
    const selections = useWorkbook((c) => c.selections);
    const rules = useMemo(() => listedRules(book, sheetId, kind), [book, sheetId, kind]);
    const selected = selectedRanges({ selections });
    const marked = rules.map(({ ranges }) => ranges.some((range) => selected.some((rect) => meets(range, rect))));

    const listRef = useRef<HTMLUListElement>(null);
    const addRef = useRef<HTMLButtonElement>(null);
    // The place in the list that takes the focus once the rules have changed, or as the list mounts.
    const focusAt = useRef(
        focusId === undefined
            ? undefined
            : Math.max(
                  0,
                  rules.findIndex(({ id }) => id === focusId),
              ),
    );

    const write = (at: number | undefined, recipe: Recipe) => {
        const { book: before } = getContext();
        setContext(recipe);
        // A refused write changes no rule, so it moves no focus later.
        if (getContext().book !== before) focusAt.current = at;
    };
    const open = ({ id, ranges: [[row, column]] }: ListedRule) => {
        setContext((ctx) => {
            reachView(ctx, row, column);
            centerCellInView(ctx, row, column);
        });
        onOpen(id);
    };
    const remove = (at: number, ids: string[]) =>
        write(at, (ctx, apply) => deleteRules(ctx, apply, sheetId, kind, ids));
    const move = (from: number, to: number) => {
        // At either end the button just pressed is disabled, which would drop the focus.
        const atEnd = to === 0 || to === rules.length - 1;
        write(atEnd ? to : undefined, (ctx, apply) =>
            moveRule(ctx, apply, sheetId, rules[from].id, to < from ? 'winner' : 'loser'),
        );
    };

    useEffect(() => {
        const at = focusAt.current;
        if (at === undefined) return;
        focusAt.current = undefined;
        const row = listRef.current?.children[Math.min(at, rules.length - 1)];
        (row?.querySelector('button') ?? addRef.current)?.focus();
    }, [rules]);

    const selection = `${sheetId} ${selectionText({ book, currentSheetId: sheetId, selections }, sheetId, true)}`;
    const firstMarked = marked.indexOf(true);
    const scrolledFor = useRef<string>(undefined);
    useEffect(() => {
        // Only a new selection scrolls, not a rule that moved or changed.
        if (scrolledFor.current === selection) return;
        scrolledFor.current = selection;
        if (firstMarked >= 0) listRef.current?.children[firstMarked]?.scrollIntoView({ block: 'nearest' });
    }, [selection, firstMarked]);

    if (rules.length === 0) {
        return (
            <EmptyState
                message="No rules on this sheet"
                action={
                    <Button ref={addRef} variant="outline" onClick={onAdd}>
                        Add rule
                    </Button>
                }
            />
        );
    }
    return (
        <div className="flex h-full flex-col">
            <ul ref={listRef} className="min-h-0 flex-1 overflow-y-auto pt-(--app-gutter-y)">
                {rules.map((rule, at) => (
                    <RuleRow
                        key={rule.id}
                        rule={rule}
                        sheetId={sheetId}
                        marked={marked[at]}
                        at={at}
                        last={rules.length - 1}
                        onOpen={open}
                        onMove={kind === 'conditionalFormat' ? move : undefined}
                        onRemove={remove}
                    />
                ))}
            </ul>
            <div className="flex shrink-0 items-center justify-between gap-2 border-t app-gutter-x py-2">
                <p className="text-xs text-muted-foreground">
                    {kind === 'conditionalFormat' && 'The top rule wins. '}
                    Marked rules are on the selected cells.
                </p>
                <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                        remove(
                            0,
                            rules.map(({ id }) => id),
                        )
                    }
                >
                    Remove all
                </Button>
            </div>
        </div>
    );
}

type RuleRowProps = {
    rule: ListedRule;
    sheetId: string;
    marked: boolean;
    at: number;
    last: number;
    onOpen: (rule: ListedRule) => void;
    // None for a kind whose order says nothing.
    onMove?: (from: number, to: number) => void;
    onRemove: (at: number, ids: string[]) => void;
};

// Draws its own buttons: handed in as children they would be new, and drawn again, on each step of the selection.
function RuleRow({ rule, sheetId, marked, at, last, onOpen, onMove, onRemove }: RuleRowProps) {
    const { id, ranges, summary, swatch } = rule;
    const [pointed, setPointed] = useState(false);
    const covers = rangesText(ranges);

    useRuleOutline(sheetId, pointed ? covers : undefined);

    return (
        <li
            className={cn('group eigen-list-item flex items-center app-gutter-x', marked && 'eigen-list-item-active')}
            onMouseEnter={() => setPointed(true)}
            onMouseLeave={() => setPointed(false)}
            onFocus={() => setPointed(true)}
            onBlur={() => setPointed(false)}
        >
            <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-3 py-2 text-left"
                aria-current={marked || undefined}
                onClick={() => onOpen(rule)}
            >
                {swatch}
                <span className="min-w-0 flex-1">
                    <span
                        className="block truncate text-sm pointer-coarse:line-clamp-2 pointer-coarse:whitespace-normal pointer-coarse:wrap-anywhere"
                        title={summary}
                    >
                        {summary}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground" title={covers}>
                        {covers}
                    </span>
                </span>
            </button>
            {/* Around the buttons, as a disabled one sets an opacity of its own. */}
            <div className={cn('flex shrink-0', HOVER_REVEAL_CLASS)}>
                {onMove && (
                    <>
                        <RowButton
                            icon={ArrowUp}
                            tooltipText="Move up"
                            disabled={at === 0}
                            onClick={() => onMove(at, at - 1)}
                        />
                        <RowButton
                            icon={ArrowDown}
                            tooltipText="Move down"
                            disabled={at === last}
                            onClick={() => onMove(at, at + 1)}
                        />
                    </>
                )}
                <RowButton icon={Trash2} tooltipText="Delete rule" onClick={() => onRemove(at, [id])} />
            </div>
        </li>
    );
}

// Stored with the winner last.
function listedRules(book: Book, sheetId: string, kind: RulesKind): ListedRule[] {
    const sheet = book.sheet(sheetId);
    if (!sheet) return [];
    const rules =
        kind === 'validation'
            ? sheet.rules(kind).map(([id, { ranges, rule }]) => ({
                  id,
                  ranges,
                  summary: describeValidation(rule, { book }),
                  swatch: <ValidationSwatch rule={rule} />,
              }))
            : sheet.rules(kind).map(([id, rule]) => ({
                  id,
                  ranges: rule.ranges,
                  summary: describeRule(rule, { book }),
                  swatch: <RuleSwatch rule={rule} />,
              }));
    return rules.reverse();
}
