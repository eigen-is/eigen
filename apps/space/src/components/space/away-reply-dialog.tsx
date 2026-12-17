// The dialog that edits the away reply, which the Edit button of Space's Away reply section opens: the switch that
// turns it on, its first and last day, and the message. The days are local dates, saved as the local midnight that
// starts the first day and the one that ends the last, so the server needs no time zone. Everything waits for
// Save, which sends only what changed.

import { addDays, toLocalDateString } from '@workspace/lib/calendar';
import { AWAY_REPLY_HTML_MAX_LENGTH } from '@workspace/lib/constants/mail';
import { awayReplyLastDay } from '@workspace/lib/mail';
import { useUpdateSpaceSettings } from '@workspace/lib/space';
import type { AwayReply } from '@workspace/lib/types/settings';
import { LightEditor } from '@workspace/ui/components/editor';
import { Field, FieldError, FieldLabel } from '@workspace/ui/components/field';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { useFormSubmitted } from '@workspace/ui/components/form-shell';
import { SwitchRow } from '@workspace/ui/components/layout/app';
import { TextField } from '@workspace/ui/components/text-field';
import { useId, useState } from 'react';

// Without it the year takes six digits, which Date can't parse.
const MAX_DAY = '9999-12-31';

type AwayReplyDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    reply: AwayReply | undefined;
};

type Fields = { on: boolean; firstDay: string; lastDay: string; html: string };

export function AwayReplyDialog({ open, onOpenChange, reply }: AwayReplyDialogProps) {
    return (
        <FormDialog open={open} onOpenChange={onOpenChange} title="Away reply">
            <AwayReplyForm reply={reply} />
        </FormDialog>
    );
}

function AwayReplyForm({ reply }: { reply: AwayReply | undefined }) {
    const save = useUpdateSpaceSettings();
    const [stored] = useState(() => fieldsOf(reply));
    // A first reply starts today.
    const [loaded] = useState(() => (reply ? stored : { ...stored, firstDay: toLocalDateString(new Date()) }));
    const [fields, setFields] = useState(loaded);
    const edit = (change: Partial<Fields>) => setFields((current) => ({ ...current, ...change }));

    const changed =
        fields.on !== loaded.on ||
        fields.firstDay !== loaded.firstDay ||
        fields.lastDay !== loaded.lastDay ||
        fields.html !== loaded.html;
    const { on, firstDay, lastDay, html } = fields;
    // The days of the last time stay for the next, so turning the reply on can meet a last day long gone.
    const lastDayProblem =
        (firstDay && lastDay && lastDay < firstDay && 'The last day is before the first') ||
        (on && lastDay && lastDay < toLocalDateString(new Date()) && 'The last day has passed');
    const messageProblem =
        html.length > AWAY_REPLY_HTML_MAX_LENGTH
            ? `Shorten the message to ${AWAY_REPLY_HTML_MAX_LENGTH.toLocaleString()} characters, formatting included`
            : on && !html && 'Add a message';

    return (
        <FormDialogForm
            changed={changed}
            submitLabel="Save"
            onSubmit={async () => {
                if (lastDayProblem || messageProblem) return false;
                await save.mutateAsync({ email: { awayReply: changesOf(stored, fields) } });
            }}
        >
            <SwitchRow
                label="Send an away reply"
                description="Each person who writes to you gets it once. Only sent while the spam filter is on."
                checked={on}
                onChange={(on) => edit({ on })}
            />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <TextField
                    label="First day"
                    type="date"
                    max={MAX_DAY}
                    value={firstDay}
                    onChange={(firstDay) => edit({ firstDay })}
                />
                <TextField
                    label="Last day (optional)"
                    type="date"
                    max={MAX_DAY}
                    value={lastDay}
                    onChange={(lastDay) => edit({ lastDay })}
                    problem={lastDayProblem}
                />
            </div>
            <MessageField html={html} onChange={(html) => edit({ html })} problem={messageProblem} />
        </FormDialogForm>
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
            <div className="max-h-[40vh] overflow-y-auto rounded-md border has-[[aria-invalid=true]]:border-destructive">
                <LightEditor
                    content={html}
                    onChange={onChange}
                    labelledBy={labelId}
                    errorId={error ? errorId : undefined}
                    submitOnModEnter
                    placeholder="I'm away until..."
                    className="px-3 py-2"
                    containerClassName="min-h-[180px] flex flex-col"
                />
            </div>
            {error && <FieldError id={errorId}>{error}</FieldError>}
        </Field>
    );
}

function fieldsOf(reply: AwayReply | undefined): Fields {
    const { on = false, start, end, html = '' } = reply ?? {};
    return {
        on,
        firstDay: start == null ? '' : toLocalDateString(new Date(start)),
        lastDay: end == null ? '' : toLocalDateString(awayReplyLastDay(end)),
        html,
    };
}

// Only what changed: a day read in another time zone than it was saved in would move with a corrected message, and a
// tab that missed a Turn off in Mail would turn the reply on again.
function changesOf(stored: Fields, { on, firstDay, lastDay, html }: Fields): AwayReply {
    return {
        ...(on !== stored.on && { on }),
        ...(firstDay !== stored.firstDay && { start: firstDay ? localMidnight(firstDay).getTime() : null }),
        ...(lastDay !== stored.lastDay && { end: lastDay ? addDays(localMidnight(lastDay), 1).getTime() : null }),
        ...(html !== stored.html && { html }),
    };
}

// A date and time without a zone reads as local time, where a bare date would read as UTC.
function localMidnight(day: string): Date {
    return new Date(`${day}T00:00`);
}
