// The lines of one day of the security log, newest first, as rows drawn only near the view, with the shared keyboard
// model: the arrows move and Enter opens. A row names who acted, what happened, the kind of line and the address it
// came from, and its time in UTC like the day, with a red Failed on a refused sign-in. The Security log page passes
// the lines and opens the one a row picks by its place in the lines.

import { formatTime } from '@workspace/lib/date';
import type { Reference } from '@workspace/lib/types/owner';
import type { SecurityLogKind, SecurityLogLine } from '@workspace/lib/types/security-log';
import { Badge } from '@workspace/ui/components/badge';
import { useKeyboardListNavigation } from '@workspace/ui/hooks/use-keyboard-list-navigation';
import { useListVirtualizer } from '@workspace/ui/hooks/use-list-virtualizer';
import { cn } from '@workspace/ui/lib/utils';
import { useMemo, useRef } from 'react';
import { describeLine, lineActor } from './describe-line';

// A first guess only, as every row is measured.
const ROW_HEIGHT = 76;

const KINDS: Record<SecurityLogKind, string> = {
    'sign-in': 'Sign-in',
    'own-change': 'Own change',
    admin: 'Admin',
    'cap-reached': 'Daily limit',
    started: 'Start',
};

type SecurityLogListProps = {
    lines: readonly SecurityLogLine[];
    openIndex?: number;
    nameOf: (ref: Reference) => string;
    onOpen: (index: number) => void;
};

export function SecurityLogList({ lines, openIndex, nameOf, onOpen }: SecurityLogListProps) {
    const listRef = useRef<HTMLDivElement>(null);
    // A row keeps its line's place in the lines, which the URL names.
    const rows = useMemo(() => lines.map((line, index) => ({ line, id: String(index) })).reverse(), [lines]);
    const openId = openIndex === undefined ? undefined : String(openIndex);

    const {
        virtualizer,
        rows: drawn,
        spacerStyle,
        rowProps,
    } = useListVirtualizer({
        items: rows,
        getKey: (row) => row.id,
        scrollRef: listRef,
        estimateSize: () => ROW_HEIGHT,
    });

    const { selectedIndex, handleKeyDown } = useKeyboardListNavigation({
        items: rows,
        activeId: openId,
        getId: (row) => row.id,
        onSelect: (id) => onOpen(Number(id)),
        containerRef: listRef,
        scrollToIndex: virtualizer.scrollToIndex,
    });

    return (
        <div
            className="min-h-0 flex-1 overflow-y-auto outline-none"
            tabIndex={0}
            ref={listRef}
            onKeyDown={handleKeyDown}
        >
            <div style={spacerStyle}>
                {drawn.map((virtual) => {
                    const { line, id } = rows[virtual.index];
                    const ip = 'ip' in line ? line.ip : null;
                    return (
                        <div key={id} {...rowProps(virtual)}>
                            <button
                                type="button"
                                tabIndex={-1}
                                className={cn(
                                    'flex w-full flex-col gap-0.5 app-gutter-x py-3 border-b text-left eigen-list-item',
                                    id === openId && 'eigen-list-item-active',
                                    id !== openId && selectedIndex === virtual.index && 'eigen-list-item-cursor',
                                )}
                                onClick={() => onOpen(Number(id))}
                            >
                                <div className="flex items-center gap-2 text-sm">
                                    <span className="truncate font-medium">{lineActor(line, nameOf)}</span>
                                    {line.kind === 'sign-in' && line.outcome === 'failed' && (
                                        <Badge variant="destructive">Failed</Badge>
                                    )}
                                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                                        {formatTime(line.at, 'UTC')}
                                    </span>
                                </div>
                                <span className="truncate text-sm">{describeLine(line, nameOf)}</span>
                                <span className="truncate text-xs text-muted-foreground">
                                    {ip ? `${KINDS[line.kind]} · ${ip}` : KINDS[line.kind]}
                                </span>
                            </button>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
