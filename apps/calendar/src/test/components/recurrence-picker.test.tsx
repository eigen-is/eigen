// The Repeat select shows a saved rule as its preset when one matches, in the form the server hands the rule back,
// and any other rule as a sentence, which stays in the list after a preset is picked. Custom… opens the dialog and
// changes nothing by itself.
import { afterEach, expect, mock, test } from 'bun:test';
import { field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pickOption, pressTrigger } from '@workspace/ui/test/pointer-press';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import { dialogTitles } from '../dialog-titles';

installHappyDom();

const { act, createElement, useState } = await import('react');
const { RecurrencePicker } = await import('../../components/recurrence-picker');

// A Friday, so the weekly preset is "Weekly on Friday".
const FRIDAY = new Date(2026, 0, 2);
// The fifth Friday of its month, which Google Calendar repeats on the last Friday.
const FIFTH_FRIDAY = new Date(2026, 0, 30);

let unmount = async () => {};
afterEach(() => unmount());

async function triggerText(value: string | null, startDate = FRIDAY, onChange = (_rrule: string | null) => {}) {
    const rendered = await renderInDocument(
        createElement(RecurrencePicker, { value, onChange, startDate, timezone: 'Europe/Amsterdam' }),
    );
    unmount = rendered.unmount;
    return field('Repeat').textContent;
}

test('a saved weekly rule, as the server returns it, shows its preset', async () => {
    expect(await triggerText('FREQ=WEEKLY;BYDAY=FR')).toBe('Weekly on Friday');
});

test('a rule no preset matches reads as a sentence', async () => {
    expect(await triggerText('FREQ=WEEKLY;INTERVAL=2;BYDAY=FR')).toBe('Custom: Every 2 weeks on Friday');
});

test('a start in the fifth week repeats monthly on the last weekday', async () => {
    const picked: (string | null)[] = [];
    await triggerText(null, FIFTH_FRIDAY, (rrule) => picked.push(rrule));
    await pickOption(field('Repeat'), 'Monthly on the last Friday');
    expect(picked).toEqual(['FREQ=MONTHLY;BYDAY=-1FR']);
});

test('a saved last-weekday rule shows its preset', async () => {
    expect(await triggerText('FREQ=MONTHLY;BYDAY=-1FR', FIFTH_FRIDAY)).toBe('Monthly on the last Friday');
});

// The picker under a form that keeps the rule, as the event dialogs do.
const onChange = mock((_rrule: string | null) => {});
let setStart = (_start: Date) => {};
function Form({ rule }: { rule: string | null }) {
    const [value, setValue] = useState(rule);
    const [startDate, setStartDate] = useState(FRIDAY);
    setStart = setStartDate;
    return createElement(RecurrencePicker, {
        value,
        onChange: (rrule) => {
            onChange(rrule);
            setValue(rrule);
        },
        startDate,
        timezone: 'Europe/Amsterdam',
    });
}

async function open(rule: string | null) {
    onChange.mockClear();
    ({ unmount } = await renderInDocument(createElement(Form, { rule })));
}

const done = () =>
    act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Done')?.click());

test('Custom… opens the dialog, and the rule changes with Done', async () => {
    await open(null);
    await pickOption(field('Repeat'), 'Custom…');
    expect(dialogTitles()).toEqual(['Custom recurrence']);
    expect(onChange).not.toHaveBeenCalled();
    await type('Repeat every', '2');
    await done();
    expect(dialogTitles()).toEqual([]);
    expect(onChange.mock.calls).toEqual([['FREQ=WEEKLY;INTERVAL=2;BYDAY=FR']]);
    expect(field('Repeat').textContent).toBe('Custom: Every 2 weeks on Friday');
});

test('a custom pick that says what a preset says shows as the preset', async () => {
    await open('FREQ=WEEKLY;INTERVAL=2;BYDAY=FR');
    await pickOption(field('Repeat'), 'Custom…');
    await type('Repeat every', '1');
    await done();
    expect(field('Repeat').textContent).toBe('Weekly on Friday');
});

test('a custom rule can be picked back after a preset', async () => {
    await open('FREQ=WEEKLY;INTERVAL=2;BYDAY=FR');
    await pickOption(field('Repeat'), 'Daily');
    await pickOption(field('Repeat'), 'Does not repeat');
    await pickOption(field('Repeat'), 'Custom: Every 2 weeks on Friday');
    expect(onChange.mock.calls).toEqual([['FREQ=DAILY'], [null], ['FREQ=WEEKLY;INTERVAL=2;BYDAY=FR']]);
});

test('a replaced rule that a new start date makes a preset is listed once', async () => {
    await open('FREQ=WEEKLY;BYDAY=TH');
    await pickOption(field('Repeat'), 'Daily');
    await act(async () => setStart(new Date(2026, 0, 1)));
    await pressTrigger(field('Repeat'));
    expect([...document.querySelectorAll('[role="option"]')].map((row) => row.textContent)).toEqual([
        'Does not repeat',
        'Daily',
        'Weekly on Thursday',
        'Monthly on the first Thursday',
        'Annually on 1 January',
        'Every weekday (Monday to Friday)',
        'Custom…',
    ]);
});
