// The row of the event dialogs for the event's call: Add call, or who can join it, in a word and a sentence, and a Remove button. The dialog owns
// the value and saves it with the event; the server makes the call then and puts its link in the event. A server
// without calls offers no new one, and still shows the call an event has.

import { useCallsEnabled, usePublicConfig } from '@workspace/lib/public';
import type { EventCallInput } from '@workspace/lib/types/calendar';
import {
    DEFAULT_MEETING_ACCESS,
    MEETING_ACCESS,
    MEETING_ACCESS_HINTS,
    MEETING_ACCESS_LABELS,
} from '@workspace/lib/types/call';
import { Button } from '@workspace/ui/components/button';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { OptionSelect } from '@workspace/ui/components/option-select';
import { Video, X as XIcon } from 'lucide-react';

type CallFieldProps = {
    // Undefined while it isn't known yet who can join.
    call: EventCallInput | undefined;
    onChange: (call: EventCallInput) => void;
    // The save moves the event to another owner's calendar, which takes no change of the call along.
    changesOwner?: boolean;
};

export function CallField({ call, onChange, changesOwner = false }: CallFieldProps) {
    const callsEnabled = useCallsEnabled();
    const { data: publicConfig } = usePublicConfig();
    if (call === null && !callsEnabled) return null;

    // Open lets in anyone with the link, which works only while public links are on.
    const offersOpen = publicConfig?.publicLinks === true || call?.access === 'open';
    const options = MEETING_ACCESS.filter((access) => access !== 'open' || offersOpen).map((value) => ({
        value,
        label: MEETING_ACCESS_LABELS[value],
    }));

    const hint = changesOwner ? 'You can change the call after the move' : call && MEETING_ACCESS_HINTS[call.access];

    return (
        <div className="flex items-center gap-3">
            <Video className="h-4 w-4 text-muted-foreground shrink-0" />
            <div className="flex flex-1 flex-wrap items-center gap-2">
                {call === null ? (
                    <Button
                        variant="outline"
                        disabled={changesOwner}
                        onClick={() => onChange({ access: DEFAULT_MEETING_ACCESS })}
                    >
                        Add call
                    </Button>
                ) : (
                    <>
                        <OptionSelect
                            aria-label="Who can join"
                            value={call?.access}
                            onChange={(access) => onChange({ access })}
                            options={options}
                            disabled={!call || changesOwner}
                        />
                        <TooltipButton
                            icon={XIcon}
                            tooltipText="Remove call"
                            disabled={changesOwner}
                            onClick={() => onChange(null)}
                        />
                    </>
                )}
                {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
            </div>
        </div>
    );
}
