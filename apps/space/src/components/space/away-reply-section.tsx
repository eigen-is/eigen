// The Away reply section of Space's Mail settings: how the reply stands, the switch that turns it on, and under it,
// while it is on, its first and last day and the message with their Save. Turning it on waits for that Save, since a
// reply needs a message; turning it off leaves no Save to wait for, so it works at once. The days are local dates,
// saved as the local midnight that starts the first day and the one that ends the last, so the server needs no time zone.

import { addDays, MAX_LOCAL_DATE, toLocalDateString } from '@workspace/lib/calendar';
import { AWAY_REPLY_HTML_MAX_LENGTH } from '@workspace/lib/constants/mail';
import { awayReplyLastDay, awayReplySentence } from '@workspace/lib/mail';
import { useSaveAwayReply, useSpaceSettings, useUpdateSpaceSettings } from '@workspace/lib/space';
import type { AwayReply } from '@workspace/lib/types/settings';
import { awayReplyState } from '@workspace/lib/types/settings';
import { LightEditor } from '@workspace/ui/components/editor';
import { Field, FieldError, FieldLabel } from '@workspace/ui/components/field';
import { useFormSubmitted } from '@workspace/ui/components/form-shell';
import {
    ErrorState,
    LoadingState,
    PageForm,
    SettingsRows,
    SettingsSection,
    SwitchRow,
} from '@workspace/ui/components/layout/app';
import { TextField } from '@workspace/ui/components/text-field';
import { useNow } from '@workspace/ui/hooks/use-now';
import { useEffect, useId, useRef, useState } from 'react';

type Fields = { firstDay: string; lastDay: string; html: string };

export function AwayReplySection() {
    const { data, isError } = useSpaceSettings();
    if (data) return <AwayReplySettings reply={data.email?.awayReply} />;
    return isError ? <ErrorState message="Failed to load your away reply." /> : <LoadingState />;
}

function AwayReplySettings({ reply }: { reply: AwayReply | undefined }) {
    const turnOff = useUpdateSpaceSettings();
    const save = useSaveAwayReply();
    const now = useNow();
    const state = awayReplyState(reply, now.getTime());
    const running = state === 'running' || state === 'scheduled';
    const stored = fieldsOf(reply);

    // Switched on here and not saved yet.
    const [starting, setStarting] = useState(false);
    const [typed, setTyped] = useState<Partial<Fields>>({});
    const fields = { ...stored, ...typed };
    const edit = (change: Partial<Fields>) => setTyped((current) => ({ ...current, ...change }));

    // Once a save arrives the switch and the days follow what is stored, or a tab that missed a turn off in another
    // would turn the reply on again with its next Save. What was typed while the save ran stays.
    const [seen, setSeen] = useState(reply);
    if (reply !== seen) {
        setSeen(reply);
        setStarting(false);
        setTyped(changedFields(stored, fields));
    }

    const today = toLocalDateString(now);
    const { firstDay, lastDay, html } = fields;
    const lastDayProblem =
        (firstDay && lastDay && lastDay < firstDay && 'The last day is before the first') ||
        // A stored one can read as yesterday in a time zone further west, where the reply still runs.
        (lastDay && lastDay < today && (!running || lastDay !== stored.lastDay) && 'The last day has passed');
    const messageProblem =
        html.length > AWAY_REPLY_HTML_MAX_LENGTH
            ? `Shorten the message to ${AWAY_REPLY_HTML_MAX_LENGTH.toLocaleString()} characters, formatting included`
            : !html && 'Add a message';

    const toggle = (on: boolean) => {
        setStarting(on);
        if (!on) {
            // Also when nothing is stored yet, since the Save that turned it on may still run.
            turnOff.mutate({ email: { awayReply: { on } } });
            return;
        }
        // The days of the last time are still there.
        if (firstDay < today) edit({ firstDay: today });
        if (lastDay < today) edit({ lastDay: '' });
    };

    const change: AwayReply = { ...(!running && { on: true }), ...toReply(changedFields(stored, fields)) };
    const changed = Object.keys(change).length > 0;

    // The line in Mail links here. The router scrolls to a hash before the settings have loaded, which is too early.
    const sectionRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (window.location.hash === '#away-reply') sectionRef.current?.scrollIntoView();
    }, []);

    return (
        <div ref={sectionRef}>
            <SettingsSection title="Away reply" description={awayReplySentence(reply, now.getTime())}>
                <SettingsRows>
                    <SwitchRow
                        label="Send an away reply"
                        description="Each person who writes to you gets it once. Only sent while the spam filter is on."
                        checked={running || starting}
                        onChange={toggle}
                    />
                </SettingsRows>
                {(running || starting) && (
                    <PageForm
                        changed={changed}
                        submitLabel="Save"
                        autoFocus={false}
                        onSubmit={async () => {
                            if (lastDayProblem || messageProblem) return false;
                            if (changed) await save.mutateAsync(change);
                        }}
                    >
                        <SettingsRows>
                            <TextField
                                label="First day"
                                type="date"
                                max={MAX_LOCAL_DATE}
                                value={firstDay}
                                onChange={(firstDay) => edit({ firstDay })}
                            />
                            <TextField
                                label="Last day (optional)"
                                type="date"
                                max={MAX_LOCAL_DATE}
                                value={lastDay}
                                onChange={(lastDay) => edit({ lastDay })}
                                problem={lastDayProblem}
                            />
                        </SettingsRows>
                        <MessageField html={html} onChange={(html) => edit({ html })} problem={messageProblem} />
                    </PageForm>
                )}
            </SettingsSection>
        </div>
    );
}

// Its own component, since the form's submitted state is read inside the form.
function MessageField({
    html,
    onChange,
    problem,
}: {
    html: string;
    onChange: (html: string) => void;
    problem: string | false;
}) {
    const labelId = useId();
    const errorId = useId();
    const submitted = useFormSubmitted();
    const error = submitted && problem;
    return (
        <Field>
            <FieldLabel id={labelId}>Message</FieldLabel>
            <LightEditor
                content={html}
                onChange={onChange}
                labelledBy={labelId}
                errorId={error ? errorId : undefined}
                submitOnModEnter
                placeholder="I'm away until..."
                className="p-4"
                containerClassName="relative flex flex-col min-h-[200px] border rounded-md bg-background has-[[aria-invalid=true]]:border-destructive"
            />
            {error && <FieldError id={errorId}>{error}</FieldError>}
        </Field>
    );
}

function fieldsOf(reply: AwayReply | undefined): Fields {
    const { start, end, html = '' } = reply ?? {};
    return {
        firstDay: start == null ? '' : toLocalDateString(new Date(start)),
        lastDay: end == null ? '' : toLocalDateString(awayReplyLastDay(end)),
        html,
    };
}

// Only these are saved: a day read in another time zone than it was saved in would move with a corrected message.
function changedFields(stored: Fields, { firstDay, lastDay, html }: Fields): Partial<Fields> {
    return {
        ...(firstDay !== stored.firstDay && { firstDay }),
        ...(lastDay !== stored.lastDay && { lastDay }),
        ...(html !== stored.html && { html }),
    };
}

function toReply({ firstDay, lastDay, html }: Partial<Fields>): AwayReply {
    return {
        ...(firstDay !== undefined && { start: firstDay ? localMidnight(firstDay).getTime() : null }),
        ...(lastDay !== undefined && { end: lastDay ? addDays(localMidnight(lastDay), 1).getTime() : null }),
        ...(html !== undefined && { html }),
    };
}

// A date and time without a zone reads as local time, where a bare date would read as UTC.
function localMidnight(day: string): Date {
    return new Date(`${day}T00:00`);
}
