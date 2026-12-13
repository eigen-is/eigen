// The Security log page, for the owner and every admin: one UTC day of the server's security log, newest line first,
// in tabs by kind. Previous and next day step through the days the log keeps, and the line the URL's `line` names
// opens beside the list with the whole line as written. Notes above the list say when the day was cut, when lines
// could not be read, and when the server cannot write the log.

import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { formatDateTime, formatDayMonth, formatFullDateTime, formatTime, isCalendarDay } from '@workspace/lib/date';
import { usePeople } from '@workspace/lib/public';
import { useSecurityLogDay, useServerSettings } from '@workspace/lib/settings';
import type { Reference } from '@workspace/lib/types/owner';
import type { SecurityLogDay, SecurityLogLine } from '@workspace/lib/types/security-log';
import { Alert, AlertDescription } from '@workspace/ui/components/alert';
import { CodeBlock, CodeBlockContent } from '@workspace/ui/components/code-block';
import {
    DetailMeta,
    DetailSection,
    EmptyState,
    ErrorState,
    ListDetailLayout,
    LoadingState,
} from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { Tabs, TabsList, TabsTrigger } from '@workspace/ui/components/tabs';
import { useDetailHistory } from '@workspace/ui/hooks/use-detail-history';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useMemo } from 'react';
import { describeLine, lineActor, lineReferences } from '../components/admin/security-log/describe-line';
import { SecurityLogList } from '../components/admin/security-log/security-log-list';

// All is no kind, so cap and start lines show only there.
const TABS = [
    { kind: undefined, label: 'All' },
    { kind: 'sign-in', label: 'Sign-ins' },
    { kind: 'own-change', label: 'Own changes' },
    { kind: 'admin', label: 'Admin' },
] as const;

type SecurityLogTab = NonNullable<(typeof TABS)[number]['kind']>;

const DAY_MS = 24 * 60 * 60 * 1000;

const toKind = (value: unknown) => TABS.find((tab) => tab.kind !== undefined && tab.kind === value)?.kind;

type SecurityLogSearch = {
    day?: string;
    kind?: SecurityLogTab;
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

    const oldest = logDays === undefined ? undefined : utcDay(Date.now() - logDays * DAY_MS);
    const listToolbar = (
        <div className="flex items-center gap-1">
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
            <span className="px-1 text-sm font-medium">
                {formatDayMonth(dayStart(day), { year: true, weekday: 'short', timeZone: 'UTC' })} (UTC)
            </span>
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
            <div className="app-gutter-x py-2">
                <Tabs value={kind ?? 'all'} onValueChange={showKind}>
                    <TabsList className="w-full">
                        {TABS.map((tab) => (
                            <TabsTrigger key={tab.label} value={tab.kind ?? 'all'} className="flex-1 text-xs">
                                {tab.label}
                            </TabsTrigger>
                        ))}
                    </TabsList>
                </Tabs>
            </div>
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
                        // A day or tab read before shows at once, so the key starts its list at the top.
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

type SecurityLogNotesProps = { day: SecurityLogDay; kind: SecurityLogTab | undefined; logDays: number | undefined };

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
                        {!kind && ' A tab narrows them down.'}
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
