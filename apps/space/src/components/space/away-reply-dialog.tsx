// The dialog that edits the away reply, which the Edit button of Space's Away reply section opens: the switch that
// turns it on, its first and last day, and the message. The days are local dates, saved as the local midnight that
// starts the first day and the one that ends the last, so the server needs no time zone. Everything waits for Save.

import { addDays, toLocalDateString } from '@workspace/lib/calendar/calendar-utils';
import { AWAY_REPLY_HTML_MAX_LENGTH } from '@workspace/lib/constants/mail';
import { useUpdateSpaceSettings } from '@workspace/lib/space';
import type { AwayReply } from '@workspace/lib/types/settings';
import { LightEditor } from '@workspace/ui/components/editor';
import { Field, FieldError, FieldLabel } from '@workspace/ui/components/field';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { useFormSubmitted } from '@workspace/ui/components/form-shell';
import { SwitchRow } from '@workspace/ui/components/layout/app';
import { TextField } from '@workspace/ui/components/text-field';
import { useId, useState } from 'react';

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
    const [loaded] = useState(() => fieldsOf(reply));
    const [fields, setFields] = useState(loaded);
    // The editor hands its text over once it has read the message, so an empty one is known before any edit.
    const [text, setText] = useState('');
    const edit = (change: Partial<Fields>) => setFields((current) => ({ ...current, ...change }));

    const changed =
        fields.on !== loaded.on ||
        fields.firstDay !== loaded.firstDay ||
        fields.lastDay !== loaded.lastDay ||
        fields.html !== loaded.html;
    const lastDayProblem =
        fields.firstDay && fields.lastDay && fields.lastDay < fields.firstDay && 'The last day is before the first';
    const messageProblem =
        fields.html.length > AWAY_REPLY_HTML_MAX_LENGTH
            ? `Shorten the message to ${AWAY_REPLY_HTML_MAX_LENGTH.toLocaleString()} characters, formatting included`
            : fields.on && !text.trim() && 'Write the message people get';

    return (
        <FormDialogForm
            changed={changed}
            submitLabel="Save"
            onSubmit={async () => {
                if (lastDayProblem || messageProblem) return false;
                await save.mutateAsync({ email: { awayReply: replyOf(fields) } });
            }}
        >
            <SwitchRow
                label="Send an away reply"
                description="Each sender's first mail to you gets it once. Replies go out only while the spam filter is on."
                checked={fields.on}
                onChange={(on) => edit({ on })}
            />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <TextField
                    label="First day"
                    type="date"
                    value={fields.firstDay}
                    onChange={(firstDay) => edit({ firstDay })}
                />
                <TextField
                    label="Last day (optional)"
                    type="date"
                    value={fields.lastDay}
                    onChange={(lastDay) => edit({ lastDay })}
                    problem={lastDayProblem}
                />
            </div>
            <MessageField
                html={fields.html}
                onChange={(html) => edit({ html })}
                onChangeText={setText}
                problem={messageProblem}
            />
        </FormDialogForm>
    );
}

// Its own component, since the form's submitted state is read inside the form.
function MessageField({
    html,
    onChange,
    onChangeText,
    problem,
}: {
    html: string;
    onChange: (html: string) => void;
    onChangeText: (text: string) => void;
    problem: string | false;
}) {
    const labelId = useId();
    const errorId = useId();
    const submitted = useFormSubmitted();
    const error = submitted && problem;
    return (
        <Field>
            <FieldLabel id={labelId}>Message</FieldLabel>
            <div className="max-h-[40vh] overflow-y-auto rounded-md border">
                <LightEditor
                    content={html}
                    onChange={onChange}
                    onChangeText={onChangeText}
                    onReady={({ text }) => onChangeText(text)}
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

// A new reply starts today and has no last day.
function fieldsOf(reply: AwayReply | undefined): Fields {
    const { on = false, start, end, html = '' } = reply ?? {};
    return {
        on,
        firstDay: toLocalDateString(start == null ? new Date() : new Date(start)),
        lastDay: end == null ? '' : toLocalDateString(addDays(new Date(end), -1)),
        html,
    };
}

function replyOf({ on, firstDay, lastDay, html }: Fields): AwayReply {
    return {
        on,
        start: firstDay ? localMidnight(firstDay).getTime() : null,
        end: lastDay ? addDays(localMidnight(lastDay), 1).getTime() : null,
        html,
    };
}

// A date and time without a zone reads as local time, where a bare date would read as UTC.
function localMidnight(day: string): Date {
    return new Date(`${day}T00:00`);
}
