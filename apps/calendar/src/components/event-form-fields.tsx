// The fields the New event and Edit event dialogs share: title, dates and times, all day, repeat, calendar, place,
// notes, and whether the event is free and private. The dialogs own the state; this file moves an end along with its
// start date, keeps it after a new start time, hands them only whole dates, and turns the fields into the start and end
// a save sends.

import { addDays, MAX_LOCAL_DATE, occurrenceDateToString, toLocalDateString } from '@workspace/lib/calendar';
import { NEW_EVENT_MINUTES } from '@workspace/lib/constants/calendar';
import { softMark } from '@workspace/lib/constants/colors';
import type { CalendarOption, EventAvailability, EventVisibility } from '@workspace/lib/types/calendar';
import { FIELD_MESSAGES } from '@workspace/lib/validation';
import { Checkbox } from '@workspace/ui/components/checkbox';
import { Input } from '@workspace/ui/components/input';
import { Label } from '@workspace/ui/components/label';
import { OptionSelect } from '@workspace/ui/components/option-select';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select';
import { TextField } from '@workspace/ui/components/text-field';
import { Textarea } from '@workspace/ui/components/textarea';
import { cn } from '@workspace/ui/lib/utils';
import { AlignLeft, Briefcase, Calendar, Clock, MapPin, UsersRound } from 'lucide-react';
import type { ReactNode } from 'react';
import { useId, useState } from 'react';
import { calendarKey } from './calendar-utils';
import { RecurrencePicker } from './recurrence-picker';
import { addMinutes, endAfter, endForStart, roundToNext15Minutes, TimeSelect, toTimeString } from './time-select';

// The times and the repeat as the fields show them. They change together, because a preset rule names the start's
// weekday and an end means nothing beside another start.
export type EventFieldTimes = {
    allDay: boolean;
    rrule: string | null;
    startDate: string;
    startTime: string;
    endDate: string;
    endTime: string;
};

const TIME_FIELDS = ['allDay', 'rrule', 'startDate', 'startTime', 'endDate', 'endTime'] as const;

export function timesDiffer(a: EventFieldTimes, b: EventFieldTimes): boolean {
    return TIME_FIELDS.some((field) => a[field] !== b[field]);
}

// All-day bounds are midnight UTC with an exclusive end, so the last day counts one past it.
export function buildEventTimes({ allDay, startDate, startTime, endDate, endTime }: EventFieldTimes): {
    start: Date;
    end: Date;
} {
    if (allDay) {
        const start = new Date(`${startDate}T00:00:00Z`);
        const end = new Date(`${endDate}T00:00:00Z`);
        end.setUTCDate(end.getUTCDate() + 1);
        return { start, end };
    }
    return { start: new Date(`${startDate}T${startTime}`), end: new Date(`${endDate}T${endTime}`) };
}

// What the user types or picks beside the times.
export type EventFieldDetails = {
    title: string;
    description: string;
    location: string;
    calendarKey: string;
    visibility: EventVisibility;
    availability: EventAvailability;
};

// What an event is until the user picks: a whole day, such as a holiday, leaves the time in it free.
export function defaultAvailability(allDay: boolean): EventAvailability {
    return allDay ? 'free' : 'busy';
}

const AVAILABILITY_OPTIONS = [
    { value: 'busy', label: 'Busy' },
    { value: 'free', label: 'Free' },
] as const;

const VISIBILITY_OPTIONS = [
    { value: 'public', label: 'Default visibility' },
    { value: 'private', label: 'Private' },
] as const;

type EventFormFieldsProps = {
    details: EventFieldDetails;
    onDetailsChange: (change: Partial<EventFieldDetails>) => void;
    times: EventFieldTimes;
    onTimesChange: (change: Partial<EventFieldTimes>) => void;
    calendarOptions: CalendarOption[];
    timezone: string;
    guests: ReactNode;
    // An invitation's details belong to the organizer, but its copy is free and private as the guest says.
    detailsDisabled?: boolean;
};

export function EventFormFields({
    details,
    onDetailsChange,
    times,
    onTimesChange,
    calendarOptions,
    timezone,
    guests,
    detailsDisabled,
}: EventFormFieldsProps) {
    const id = useId();
    const { allDay, startDate, startTime, endDate, endTime } = times;
    const isPrivate = details.visibility === 'private';

    // The end moves along, so an event past midnight or over several days keeps its length.
    const handleStartDateChange = (newStart: string) => {
        const length = Math.max(0, Date.parse(endDate) - Date.parse(startDate));
        const end = new Date(Date.parse(newStart) + length);
        onTimesChange({ startDate: newStart, endDate: occurrenceDateToString(end) });
    };

    const handleStartTimeChange = (newStart: string) => {
        const end = endForStart(new Date(`${startDate}T${newStart}`), { date: endDate, time: endTime });
        onTimesChange({ startTime: newStart, endDate: end.date, endTime: end.time });
    };

    const handleEndTimeChange = (newEnd: string, dayOffset: number) => {
        const endDay = addDays(new Date(`${startDate}T00:00`), dayOffset);
        onTimesChange({ endDate: toLocalDateString(endDay), endTime: newEnd });
    };

    return (
        <div className="space-y-4">
            <TextField
                label="Title"
                labelClassName="sr-only"
                placeholder="Add title"
                value={details.title}
                onChange={(title) => onDetailsChange({ title })}
                problem={!details.title.trim() && FIELD_MESSAGES.titleMissing}
                disabled={detailsDisabled}
                inputClassName="text-lg border-0 border-b rounded-none px-0 focus-visible:ring-0 focus-visible:border-primary"
            />

            <div className="flex items-start gap-3">
                <Clock className="h-4 w-4 mt-2 text-muted-foreground shrink-0" />
                <div className="min-w-0 flex-1 space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                        <DateField
                            label="Start date"
                            value={startDate}
                            onChange={handleStartDateChange}
                            disabled={detailsDisabled}
                            className={allDay ? 'flex-1 min-w-fit' : undefined}
                        />
                        {allDay ? (
                            <>
                                <span className="text-muted-foreground text-sm">to</span>
                                <DateField
                                    label="End date"
                                    value={endDate}
                                    min={startDate}
                                    onChange={(date) => onTimesChange({ endDate: date })}
                                    disabled={detailsDisabled}
                                    className="flex-1 min-w-fit"
                                />
                            </>
                        ) : (
                            <>
                                <Label htmlFor={`${id}-start-time`} className="sr-only">
                                    Start time
                                </Label>
                                <TimeSelect
                                    id={`${id}-start-time`}
                                    value={startTime}
                                    onChange={handleStartTimeChange}
                                    disabled={detailsDisabled}
                                />
                                <span className="text-muted-foreground text-sm">–</span>
                                <Label htmlFor={`${id}-end-time`} className="sr-only">
                                    End time
                                </Label>
                                <TimeSelect
                                    id={`${id}-end-time`}
                                    value={endTime}
                                    onChange={handleEndTimeChange}
                                    referenceTime={startTime}
                                    minTime={addMinutes(startTime, 15)}
                                    disabled={detailsDisabled}
                                />
                            </>
                        )}
                    </div>

                    <div className="flex flex-wrap items-center gap-4">
                        <div className="flex items-center gap-2">
                            <Checkbox
                                id={`${id}-all-day`}
                                checked={allDay}
                                disabled={detailsDisabled}
                                onCheckedChange={(checked) => {
                                    if (checked) return onTimesChange({ allDay: true });
                                    const start = toTimeString(roundToNext15Minutes(new Date()));
                                    const end = endAfter(new Date(`${startDate}T${start}`), NEW_EVENT_MINUTES);
                                    onTimesChange({
                                        allDay: false,
                                        startTime: start,
                                        endTime: end.time,
                                        // An event over several days keeps its last day.
                                        endDate: endDate <= startDate ? end.date : endDate,
                                    });
                                }}
                            />
                            <Label htmlFor={`${id}-all-day`}>All day</Label>
                        </div>
                        <RecurrencePicker
                            value={times.rrule}
                            onChange={(rrule) => onTimesChange({ rrule })}
                            startDate={new Date(`${startDate}T00:00:00`)}
                            timezone={timezone}
                            disabled={detailsDisabled}
                        />
                        {!allDay && (
                            <span className="text-xs text-muted-foreground ml-auto">
                                {timezone.split('/').pop()?.replace(/_/g, ' ')} time zone
                            </span>
                        )}
                    </div>
                </div>
            </div>

            {guests && (
                <div className="flex items-start gap-3">
                    <UsersRound
                        className={cn('h-4 w-4 text-muted-foreground shrink-0', detailsDisabled ? 'mt-0.5' : 'mt-2.5')}
                    />
                    <div className="min-w-0 flex-1">{guests}</div>
                </div>
            )}

            <div className="flex items-start gap-3">
                <MapPin className="h-4 w-4 mt-2.5 text-muted-foreground shrink-0" />
                <TextField
                    label="Location"
                    labelClassName="sr-only"
                    placeholder="Add location"
                    value={details.location}
                    onChange={(location) => onDetailsChange({ location })}
                    disabled={detailsDisabled}
                />
            </div>

            <div className="flex items-start gap-3">
                <AlignLeft className="h-4 w-4 mt-2.5 text-muted-foreground shrink-0" />
                <Label htmlFor={`${id}-description`} className="sr-only">
                    Description
                </Label>
                <Textarea
                    id={`${id}-description`}
                    placeholder="Add description"
                    value={details.description}
                    onChange={(e) => onDetailsChange({ description: e.target.value })}
                    disabled={detailsDisabled}
                    rows={3}
                    className="flex-1"
                />
            </div>

            {calendarOptions.length > 1 && (
                <div className="flex items-center gap-3">
                    <Calendar className="h-4 w-4 text-muted-foreground shrink-0" />
                    <Label htmlFor={`${id}-calendar`} className="sr-only">
                        Calendar
                    </Label>
                    <Select value={details.calendarKey} onValueChange={(key) => onDetailsChange({ calendarKey: key })}>
                        <SelectTrigger id={`${id}-calendar`} className="flex-1 min-w-0">
                            <SelectValue placeholder="Select calendar" />
                        </SelectTrigger>
                        <SelectContent>
                            {calendarOptions.map((cal) => (
                                <SelectItem key={calendarKey(cal)} value={calendarKey(cal)}>
                                    <div
                                        className="h-3 w-3 rounded-full shrink-0"
                                        style={{ backgroundColor: softMark(cal.color) }}
                                    />
                                    <span>{cal.name}</span>
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
            )}

            <div className="flex items-start gap-3">
                <Briefcase className="h-4 w-4 mt-2.5 text-muted-foreground shrink-0" />
                <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap gap-2">
                        <OptionSelect
                            aria-label="Availability"
                            value={details.availability}
                            onChange={(availability) => onDetailsChange({ availability })}
                            options={AVAILABILITY_OPTIONS}
                        />
                        <OptionSelect
                            aria-label="Visibility"
                            aria-describedby={isPrivate ? `${id}-private` : undefined}
                            value={details.visibility}
                            onChange={(visibility) => onDetailsChange({ visibility })}
                            options={VISIBILITY_OPTIONS}
                        />
                    </div>
                    {isPrivate && (
                        <p id={`${id}-private`} className="text-xs text-muted-foreground">
                            Only guests and people who can edit this calendar see the details.
                        </p>
                    )}
                </div>
            </div>
        </div>
    );
}

type DateFieldProps = {
    label: string;
    value: string;
    min?: string;
    onChange: (value: string) => void;
    disabled?: boolean;
    className?: string;
};

// A date input's value is empty while any part of the date is missing. Writing the old date back then would break off
// the typing, so the box stays empty until it holds a whole date or loses the focus, and the form keeps its date.
function DateField({ label, value, min, onChange, disabled, className }: DateFieldProps) {
    const id = useId();
    const [emptied, setEmptied] = useState(false);
    return (
        <>
            <Label htmlFor={id} className="sr-only">
                {label}
            </Label>
            <Input
                id={id}
                type="date"
                value={emptied ? '' : value}
                min={min}
                max={MAX_LOCAL_DATE}
                onChange={(e) => {
                    setEmptied(!e.target.value);
                    if (e.target.value) onChange(e.target.value);
                }}
                onBlur={() => setEmptied(false)}
                disabled={disabled}
                className={cn('h-8 text-sm', className)}
            />
        </>
    );
}
