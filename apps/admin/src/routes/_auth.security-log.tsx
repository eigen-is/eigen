// The Security log page, for the owner and every admin: one UTC day of the server's security log, newest line first,
// narrowed by a filter on its kind. Its toolbar is Calendar's: Today and the day at the left, previous and next day
// with the filter at the right, and on a phone or a narrow list Today and the filter fold into a kebab. The line the
// URL's `line` names opens beside the list with the whole line as written. Notes above the list say when the day was
// cut, when lines could not be read, and when the server cannot write the log.

import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { formatDateTime, formatDayMonth, formatFullDateTime, formatTime, isCalendarDay } from '@workspace/lib/date';
import { usePeople } from '@workspace/lib/public';
import { useSecurityLogDay, useServerSettings } from '@workspace/lib/settings';
import type { Reference } from '@workspace/lib/types/owner';
import type { SecurityLogDay, SecurityLogLine } from '@workspace/lib/types/security-log';
import { Alert, AlertDescription } from '@workspace/ui/components/alert';
import { Button } from '@workspace/ui/components/button';
import { CodeBlock, CodeBlockContent } from '@workspace/ui/components/code-block';
import {
    ChoiceMenuItems,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
} from '@workspace/ui/components/dropdown-menu';
import {
    DetailMeta,
    DetailSection,
    EmptyState,
    ErrorState,
    ListDetailLayout,
    LoadingState,
    useLayout,
} from '@workspace/ui/components/layout/app';
import { KebabTrigger, Toolbar, ToolbarTitle, TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select';
import { useDetailHistory } from '@workspace/ui/hooks/use-detail-history';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useMemo } from 'react';
import { describeLine, lineActor, lineReferences } from '../components/admin/security-log/describe-line';
import { SecurityLogList } from '../components/admin/security-log/security-log-list';

// All is no kind, so cap and start lines show only there.
const FILTERS = [
    { kind: undefined, label: 'All' },
    { kind: 'sign-in', label: 'Sign-ins' },
    { kind: 'own-change', label: 'Own changes' },
    { kind: 'admin', label: 'Admin' },
] as const;

type SecurityLogFilter = NonNullable<(typeof FILTERS)[number]['kind']>;

const FILTER_OPTIONS = FILTERS.map(({ kind, label }) => ({ value: kind ?? 'all', label }));

const toKind = (value: unknown) => FILTERS.find((filter) => filter.kind !== undefined && filter.kind === value)?.kind;

const DAY_MS = 24 * 60 * 60 * 1000;

type SecurityLogSearch = {
    day?: string;
    kind?: SecurityLogFilter;
    // The open line's place in the lines the day's read returned.
    line?: number;
};

export const Route = createFileRoute('/_auth/security-log')({
    component: SecurityLogRoute,
    validateSearch: (search: Record<string, unknown>): SecurityLogSearch => ({
        day: typeof search.day === 'string' && isCalendarDay(search.day) ? search.day : undefined,
        kind: toKind(search.kind),
        line:
            typeof search.line === 'number' && Number.isInteger(search.line) && search.line >= 0
                ? search.line
                : undefined,
    }),
});

function SecurityLogRoute() {
    const { day: dayParam, kind, line } = Route.useSearch();
    const navigate = useNavigate();
    const { isMobile } = useLayout();
    const today = utcDay(Date.now());
    const day = dayParam ?? today;
    const { data, isLoading, isError } = useSecurityLogDay(day, kind);
    const logDays = useServerSettings().data?.security.logDays;

    const lines = data?.lines ?? [];
    const refs = useMemo(() => [...new Set(lines.flatMap(lineReferences))], [lines]);
    const people = usePeople(refs);
    const nameOf = (ref: Reference) => people[ref]?.displayName ?? '…';
    const selected = line === undefined ? undefined : lines[line];

    const detail = useDetailHistory<number>(line !== undefined, (next, { replace, state }) =>
        navigate({ to: '/security-log', search: (prev) => ({ ...prev, line: next }), replace, state }),
    );

    // Another day or kind is another list, so the open line closes with it.
    const showDay = (next: string) =>
        navigate({ to: '/security-log', search: (prev) => ({ day: next, kind: prev.kind }) });
    const showKind = (value: string) =>
        navigate({ to: '/security-log', search: (prev) => ({ day: prev.day, kind: toKind(value) }) });
    // Today is read at the press, so a page left open past midnight doesn't go to yesterday.
    const showToday = () => showDay(utcDay(Date.now()));

    const oldest = logDays === undefined ? undefined : utcDay(Date.now() - logDays * DAY_MS);
    const dayTitle = (weekday: 'long' | 'short') =>
        formatDayMonth(dayStart(day), { weekday, year: true, timeZone: 'UTC' });
    const viewMenu = (
        <DropdownMenu>
            <KebabTrigger title="View options" />
            <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={showToday}>Today</DropdownMenuItem>
                <DropdownMenuSeparator />
                <ChoiceMenuItems value={kind ?? 'all'} options={FILTER_OPTIONS} onChange={showKind} />
            </DropdownMenuContent>
        </DropdownMenu>
    );
    // The list's own width decides, since an open line narrows it: the weekday shortens, then the day truncates,
    // and at the narrowest Today and the filter fold into the phone's kebab.
    const listToolbar = (
        <div className="@container flex-1 min-w-0">
            <Toolbar>
                <div className="flex items-center gap-2 min-w-0">
                    {!isMobile && (
                        <Button
                            variant="outline"
                            size="sm"
                            className="shrink-0 @max-[400px]:hidden"
                            onClick={showToday}
                        >
                            Today
                        </Button>
                    )}
                    <ToolbarTitle className="text-lg min-w-0">
                        <span className="@max-[520px]:hidden">{dayTitle('long')}</span>
                        <span className="hidden @max-[520px]:inline">{dayTitle('short')}</span>
                    </ToolbarTitle>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                    <div className="flex items-center">
                        <TooltipButton
                            icon={ChevronLeft}
                            tooltipText="Previous day"
                            onClick={() => showDay(shiftDay(day, -1))}
                            disabled={oldest !== undefined && day <= oldest}
                        />
                        <TooltipButton
                            icon={ChevronRight}
                            tooltipText="Next day"
                            onClick={() => showDay(shiftDay(day, 1))}
                            disabled={day >= today}
                        />
                    </div>
                    {isMobile ? (
                        viewMenu
                    ) : (
                        <>
                            <div className="hidden @max-[400px]:flex">{viewMenu}</div>
                            <Select value={kind ?? 'all'} onValueChange={showKind}>
                                <SelectTrigger className="w-36 h-8 @max-[400px]:hidden">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {FILTER_OPTIONS.map(({ value, label }) => (
                                        <SelectItem key={value} value={value}>
                                            {label}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </>
                    )}
                </div>
            </Toolbar>
        </div>
    );

    return (
        <ListDetailLayout
            listToolbar={listToolbar}
            detail={
                line !== undefined &&
                (selected ? (
                    <SecurityLogDetail line={selected} nameOf={nameOf} />
                ) : isLoading ? (
                    <LoadingState />
                ) : (
                    <EmptyState message="Line not found" />
                ))
            }
            onClose={detail.close}
        >
            {isLoading ? (
                <LoadingState />
            ) : isError || !data ? (
                <ErrorState />
            ) : (
                <>
                    <SecurityLogNotes day={data} kind={kind} logDays={logDays} />
                    {lines.length === 0 ? (
                        <EmptyState
                            message={
                                kind
                                    ? 'Nothing of this kind was logged on this day.'
                                    : 'Nothing was logged on this day.'
                            }
                        />
                    ) : (
                        // A day or filter read before shows at once, so the key starts its list at the top.
                        <SecurityLogList
                            key={`${day} ${kind ?? 'all'}`}
                            lines={lines}
                            openIndex={line}
                            nameOf={nameOf}
                            onOpen={detail.open}
                        />
                    )}
                </>
            )}
        </ListDetailLayout>
    );
}

type SecurityLogNotesProps = { day: SecurityLogDay; kind: SecurityLogFilter | undefined; logDays: number | undefined };

function SecurityLogNotes({ day, kind, logDays }: SecurityLogNotesProps) {
    const shown = day.lines.length.toLocaleString();
    return (
        <div className="flex flex-col gap-2 app-gutter-x pb-2">
            {day.failingSinceAt && (
                <Alert variant="destructive">
                    <AlertDescription>
                        Eigen hasn't been able to write to the security log since {formatDateTime(day.failingSinceAt)}.
                        New lines are lost until it can. Check the free disk space on the server.
                    </AlertDescription>
                </Alert>
            )}
            {day.matched > day.lines.length && (
                <Alert variant="warning">
                    <AlertDescription>
                        {day.matched.toLocaleString()} lines match on this day, so only the last {shown} are shown.
                        {!kind && ' A filter narrows them down.'}
                    </AlertDescription>
                </Alert>
            )}
            {day.skipped > 0 && (
                <p className="text-xs text-muted-foreground">
                    {day.skipped === 1
                        ? '1 line could not be read and is left out.'
                        : `${day.skipped.toLocaleString()} lines could not be read and are left out.`}
                </p>
            )}
            {logDays !== undefined && (
                <p className="text-xs text-muted-foreground">Days run in UTC and are kept {logDays} days.</p>
            )}
        </div>
    );
}

function SecurityLogDetail({ line, nameOf }: { line: SecurityLogLine; nameOf: (ref: Reference) => string }) {
    const utc = `${formatDayMonth(line.at, { year: true, timeZone: 'UTC' })} at ${formatTime(line.at, 'UTC')} UTC`;
    return (
        <>
            <h2 className="text-lg font-medium">{describeLine(line, nameOf)}</h2>
            <DetailMeta>
                {lineActor(line, nameOf)} · {formatFullDateTime(line.at)} · {utc}
            </DetailMeta>
            <DetailSection label="Line">
                <CodeBlock size="sm">
                    <CodeBlockContent wrap>{JSON.stringify(line, null, 2)}</CodeBlockContent>
                </CodeBlock>
            </DetailSection>
        </>
    );
}

function utcDay(time: number): string {
    return new Date(time).toISOString().slice(0, 10);
}

function dayStart(day: string): Date {
    return new Date(`${day}T00:00:00Z`);
}

function shiftDay(day: string, days: number): string {
    return utcDay(dayStart(day).getTime() + days * DAY_MS);
}
