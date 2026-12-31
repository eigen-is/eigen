import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { expectFormContract, field, type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { pickOption } from '@workspace/ui/test/pointer-press';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { act, createElement, useState } = await import('react');
const { CustomRecurrenceDialog } = await import('../../components/custom-recurrence-dialog');

const onDone = mock((_rrule: string) => {});
let unmount = async () => {};
afterEach(() => unmount());
beforeEach(() => onDone.mockClear());

// A Thursday, the fourth of its month.
const THURSDAY = new Date(2026, 11, 24);

function Harness({ value, startDate }: { value: string | null; startDate: Date }) {
    const [open, onOpenChange] = useState(true);
    return createElement(CustomRecurrenceDialog, {
        open,
        onOpenChange,
        value,
        startDate,
        timezone: 'Europe/Amsterdam',
        onDone,
    });
}

async function open(value: string | null = null, startDate = THURSDAY) {
    ({ unmount } = await renderInDocument(createElement(Harness, { value, startDate })));
}

const click = (label: string) => act(async () => field(label).click());
const buttonNamed = (label: string) =>
    [...document.querySelectorAll('button')].find((button) => button.textContent === label);
const done = () => act(async () => buttonNamed('Done')?.click());
const box = (label: string) => {
    const element = field(label);
    if (!(element instanceof HTMLInputElement)) throw new Error(`${label} is no input`);
    return element;
};
const errors = () => [...document.querySelectorAll('[data-slot="field-error"]')].map((error) => error.textContent);
const pressedDays = () =>
    [...document.querySelectorAll('[role="dialog"] [aria-pressed="true"]')].map((day) =>
        day.getAttribute('aria-label'),
    );

test('the custom repeat keeps the dialog contract', async () => {
    await expectFormContract({
        kind: 'dialog',
        render: () => createElement(Harness, { value: null, startDate: THURSDAY }),
        submitLabel: 'Done',
        firstField: 'Repeat every',
        onSubmit: onDone,
        makeChanged: () => type('Repeat every', '2'),
        makeInvalid: () => type('Repeat every', ''),
        invalidField: 'Repeat every',
        savesAtOnce: true,
    });
});

test('with no rule it opens weekly on the weekday of the start, and Done picks that', async () => {
    await open();
    expect(box('Repeat every').value).toBe('1');
    expect(field('Unit').textContent).toBe('week');
    expect(pressedDays()).toEqual(['Thursday']);
    expect(field('Never').getAttribute('aria-checked')).toBe('true');
    await done();
    expect(onDone.mock.calls).toEqual([['FREQ=WEEKLY;BYDAY=TH']]);
});

test('Done with nothing changed keeps a rule of a frequency the dialog does not have', async () => {
    const rule = 'FREQ=HOURLY;INTERVAL=4';
    await open(rule);
    await done();
    expect(onDone.mock.calls).toEqual([[rule]]);
});

test('the fields make the rule', async () => {
    await open();
    await type('Repeat every', '2');
    expect(field('Unit').textContent).toBe('weeks');
    await click('Monday');
    await click('After');
    await type('Occurrences', '6');
    await done();
    expect(onDone.mock.calls).toEqual([['FREQ=WEEKLY;BYDAY=MO,TH;INTERVAL=2;COUNT=6']]);
});

test('a month offers its days, the one it opened with too, and shows no weekdays', async () => {
    await open('FREQ=MONTHLY;BYMONTHDAY=20');
    expect(field('Repeat on').textContent).toBe('Monthly on day 20');
    expect(pressedDays()).toEqual([]);
    await pickOption(field('Repeat on'), 'Monthly on the fourth Thursday');
    await pickOption(field('Repeat on'), 'Monthly on day 20');
    expect(field('Repeat on').textContent).toBe('Monthly on day 20');
    await pickOption(field('Repeat on'), 'Monthly on the fourth Thursday');
    await done();
    expect(onDone.mock.calls).toEqual([['FREQ=MONTHLY;BYDAY=+4TH']]);
});

test.each([
    ['FREQ=MONTHLY;BYMONTHDAY=1,15', 'Monthly on the 1st and 15th'],
    ['FREQ=MONTHLY', 'Monthly on day 24'],
])('%s shows its days picked, and a new end keeps them', async (rule, label) => {
    await open(rule);
    expect(field('Repeat on').textContent).toBe(label);
    await pickOption(field('Unit'), 'day');
    await pickOption(field('Unit'), 'month');
    await click('After');
    await done();
    expect(onDone.mock.calls).toEqual([[`${rule};COUNT=12`]]);
});

test('a year offers its days only when the rule has one of its own', async () => {
    await open('FREQ=YEARLY;BYMONTH=11;BYDAY=4TH');
    expect(field('Repeat on').textContent).toBe('Annually on the fourth Thursday in November');
    await pickOption(field('Repeat on'), 'Annually on 24 December');
    await done();
    expect(onDone.mock.calls).toEqual([['FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=24']]);
    await unmount();
    await open('FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=24');
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('Repeat on');
});

test('a weekday turned off and on again changes nothing, and another one keeps the rest of the rule', async () => {
    const rule = 'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,TH;WKST=SU';
    await open(rule);
    // The toggles alone, no list of choices beside them.
    expect(document.querySelector('[role="dialog"]')?.textContent?.match(/Repeat on/g)).toHaveLength(1);
    await click('Sunday');
    await click('Sunday');
    await done();
    await unmount();
    await open(rule);
    await click('Monday');
    await done();
    expect(onDone.mock.calls).toEqual([[rule], ['FREQ=WEEKLY;WKST=SU;BYDAY=MO,TH,SU;INTERVAL=2']]);
});

test('no weekday picked says so after Done, and the first day has the focus', async () => {
    await open();
    await click('Thursday');
    expect(errors()).toEqual([]);
    await done();
    expect(errors()).toEqual(['Pick at least one day']);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Monday');
    expect(onDone).not.toHaveBeenCalled();
    await pickOption(field('Unit'), 'day');
    await done();
    expect(onDone.mock.calls).toEqual([['FREQ=DAILY']]);
});

test('an end follows the unit until one is typed, and waits for its radio', async () => {
    await open();
    expect([box('End date').disabled, box('Occurrences').disabled]).toEqual([true, true]);
    expect([box('End date').value, box('Occurrences').value]).toEqual(['2027-03-25', '13']);
    await pickOption(field('Unit'), 'month');
    expect([box('End date').value, box('Occurrences').value]).toEqual(['2027-12-24', '12']);
    await pickOption(field('Unit'), 'year');
    expect([box('End date').value, box('Occurrences').value]).toEqual(['2031-12-24', '5']);
    await click('After');
    expect([box('End date').disabled, box('Occurrences').disabled]).toEqual([true, false]);
    await type('Occurrences', '8');
    await pickOption(field('Unit'), 'day');
    expect([box('End date').value, box('Occurrences').value]).toEqual(['2027-01-23', '8']);
});

test('a last day that is missing or before the first date of the rule says so after Done', async () => {
    await open();
    await click('Thursday');
    await click('Monday');
    await click('On');
    await type('End date', '2026-12-27');
    expect(errors()).toEqual([]);
    await done();
    expect(errors()).toEqual(['Pick 28 Dec 2026 or later']);
    expect(document.activeElement === box('End date')).toBe(true);
    await type('End date', '');
    expect(errors()).toEqual(['Pick a date']);
    expect(onDone).not.toHaveBeenCalled();
    await type('End date', '2026-12-28');
    expect(errors()).toEqual([]);
    await done();
    expect(onDone.mock.calls).toEqual([['FREQ=WEEKLY;BYDAY=MO;UNTIL=20261228']]);
});

test('one occurrence reads as one', async () => {
    await open('FREQ=DAILY;COUNT=1');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('occurrence');
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('occurrences');
});

test('a number of occurrences that does not fit is refused, but not under Never', async () => {
    await open();
    await click('After');
    await type('Occurrences', '3651');
    expect(errors()).toEqual(['Use a whole number from 1 to 3,650']);
    await done();
    expect(onDone).not.toHaveBeenCalled();
    await click('Never');
    expect(errors()).toEqual([]);
    await done();
    expect(onDone.mock.calls).toEqual([['FREQ=WEEKLY;BYDAY=TH']]);
});
