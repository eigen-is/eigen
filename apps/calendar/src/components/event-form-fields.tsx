// The fields the New event and Edit event dialogs share: title, dates and times, all day, repeat, calendar, place
// and notes. The dialogs own the state; this file keeps an end after its start when the start or all day changes, and
// hands them only whole dates.

import { toLocalDateString } from '@workspace/lib/calendar';
import { NEW_EVENT_MINUTES } from '@workspace/lib/constants/calendar';
import type { CalendarOption } from '@workspace/lib/types/calendar';
import { FIELD_MESSAGES } from '@workspace/lib/validation';
import { Checkbox } from '@workspace/ui/components/checkbox';
import { Input } from '@workspace/ui/components/input';
import { Label } from '@workspace/ui/components/label';
import { RequiredTextField } from '@workspace/ui/components/required-text-field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select';
import { Textarea } from '@workspace/ui/components/textarea';
import { cn } from '@workspace/ui/lib/utils';
import { AlignLeft, Calendar, Clock, MapPin } from 'lucide-react';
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

type EventFormFieldsProps = {
    title: string;
    setTitle: (value: string) => void;
    allDay: boolean;
    setAllDay: (value: boolean) => void;
    startDate: string;
    setStartDate: (value: string) => void;
    endDate: string;
    setEndDate: (value: string) => void;
    startTime: string;
    setStartTime: (value: string) => void;
    endTime: string;
    setEndTime: (value: string) => void;
    location: string;
    setLocation: (value: string) => void;
    description: string;
    setDescription: (value: string) => void;
    rruleString: string | null;
    setRruleString: (value: string | null) => void;
    selectedCalKey: string;
    setSelectedCalKey: (value: string) => void;
    calendarOptions: CalendarOption[];
    recurrenceStartDate: Date;
    timezone: string;
    attendeesSection: ReactNode;
    // An invitation's details belong to the organizer: updateEvent's linked-event guard drops them anyway.
    detailsDisabled?: boolean;
};

export function EventFormFields({
    title,
    setTitle,
    allDay,
    setAllDay,
    startDate,
    setStartDate,
    endDate,
    setEndDate,
    startTime,
    setStartTime,
    endTime,
    setEndTime,
    location,
    setLocation,
    description,
    setDescription,
    rruleString,
    setRruleString,
    selectedCalKey,
    setSelectedCalKey,
    calendarOptions,
    recurrenceStartDate,
    timezone,
    attendeesSection,
    detailsDisabled,
}: EventFormFieldsProps) {
    const id = useId();
    const handleStartTimeChange = (newStart: string) => {
        setStartTime(newStart);
        const end = endForStart(new Date(`${startDate}T${newStart}`), { date: endDate, time: endTime });
        setEndTime(end.time);
        setEndDate(end.date);
    };

    const handleEndTimeChange = (newEnd: string, dayOffset: number) => {
        setEndTime(newEnd);
        const endDay = new Date(`${startDate}T00:00`);
        endDay.setDate(endDay.getDate() + dayOffset);
        setEndDate(toLocalDateString(endDay));
    };

    return (
        <div className="space-y-4">
            <RequiredTextField
                label="Title"
                labelClassName="sr-only"
                placeholder="Add title"
                value={title}
                onChange={setTitle}
                message={FIELD_MESSAGES.titleMissing}
                disabled={detailsDisabled}
                inputClassName="text-lg border-0 border-b rounded-none px-0 focus-visible:ring-0 focus-visible:border-primary"
            />

            <div className="flex items-start gap-3">
                <Clock className="h-4 w-4 mt-2 text-muted-foreground shrink-0" />
                <div className="flex-1 space-y-3">
                    {allDay ? (
                        <div className="flex flex-wrap items-center gap-2">
                            <DateField
                                label="Start date"
                                value={startDate}
                                onChange={(date) => {
                                    setStartDate(date);
                                    if (endDate < date) setEndDate(date);
                                }}
                                disabled={detailsDisabled}
                                className="flex-1 min-w-fit"
                            />
                            <span className="text-muted-foreground text-sm">to</span>
                            <DateField
                                label="End date"
                                value={endDate}
                                min={startDate}
                                onChange={setEndDate}
                                disabled={detailsDisabled}
                                className="flex-1 min-w-fit"
                            />
                        </div>
                    ) : (
                        <div className="flex flex-wrap items-center gap-2">
                            <DateField
                                label="Start date"
                                value={startDate}
                                onChange={(date) => {
                                    setStartDate(date);
                                    setEndDate(date);
                                }}
                                disabled={detailsDisabled}
                            />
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
                        </div>
                    )}

                    <div className="flex flex-wrap items-center gap-4">
                        <div className="flex items-center gap-2">
                            <Checkbox
                                id={`${id}-all-day`}
                                checked={allDay}
                                disabled={detailsDisabled}
                                onCheckedChange={(checked) => {
                                    const isAllDay = !!checked;
                                    setAllDay(isAllDay);
                                    if (!isAllDay) {
                                        const start = toTimeString(roundToNext15Minutes(new Date()));
                                        const end = endAfter(new Date(`${startDate}T${start}`), NEW_EVENT_MINUTES);
                                        setStartTime(start);
                                        setEndTime(end.time);
                                        // An event over several days keeps its last day.
                                        if (endDate <= startDate) setEndDate(end.date);
                                    }
                                }}
                            />
                            <Label htmlFor={`${id}-all-day`}>All day</Label>
                        </div>
                        <RecurrencePicker
                            value={rruleString}
                            onChange={setRruleString}
                            startDate={recurrenceStartDate}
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

            {attendeesSection}

            <div className="flex items-start gap-3">
                <MapPin className="h-4 w-4 mt-2.5 text-muted-foreground shrink-0" />
                <Label htmlFor={`${id}-location`} className="sr-only">
                    Location
                </Label>
                <Input
                    id={`${id}-location`}
                    placeholder="Add location"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    disabled={detailsDisabled}
                    className="flex-1"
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
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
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
                    <Select value={selectedCalKey} onValueChange={setSelectedCalKey}>
                        <SelectTrigger id={`${id}-calendar`} className="flex-1 min-w-0">
                            <SelectValue placeholder="Select calendar" />
                        </SelectTrigger>
                        <SelectContent>
                            {calendarOptions.map((cal) => (
                                <SelectItem key={calendarKey(cal)} value={calendarKey(cal)}>
                                    <div className="flex items-center gap-2">
                                        <div
                                            className="h-3 w-3 rounded-full shrink-0"
                                            style={{ backgroundColor: cal.color }}
                                        />
                                        {cal.name}
                                    </div>
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
            )}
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
                // Without it the year takes six digits, which Date can't parse.
                max="9999-12-31"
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
