// A select the mouse, a finger or a pen opened gives the focus back to what had it, not to its trigger, which would
// keep the page's single-key shortcuts to itself. One the keyboard opened gives it to the trigger, and so does one in a
// form, which hears Cmd+Enter only while the focus is inside it.
import { afterEach, expect, mock, test } from 'bun:test';
import type { ReactElement } from 'react';
import { installHappyDom } from '../happy-dom';
import { nextTask, option, pickOption, pressKeyAtFocus, pressTrigger, selectTrigger } from '../pointer-press';
import { pressKey } from '../press-key';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { act, useState } = await import('react');
const { OptionSelect } = await import('../../components/option-select');
const { FormShell } = await import('../../components/form-shell');
const { FormDialog, FormDialogForm } = await import('../../components/form-dialog');
const { Dialog, DialogContent, DialogTitle } = await import('../../components/dialog');
const { Popover, PopoverContent, PopoverTrigger } = await import('../../components/popover');

let unmount = async () => {};
afterEach(() => unmount());

async function render(element: ReactElement) {
    ({ unmount } = await renderInDocument(element));
    await nextTask();
}

const onPick = mock((_kind: string) => {});

function Kind({ onChange = onPick }: { onChange?: (kind: string) => void }) {
    return (
        <OptionSelect
            aria-label="Kind"
            value="a"
            onChange={onChange}
            options={[
                { value: 'a', label: 'Alpha' },
                { value: 'b', label: 'Beta' },
            ]}
        />
    );
}

const named = (name: string) => {
    const element = document.querySelector<HTMLElement>(`[aria-label="${name}"]`);
    if (!element) throw new Error(`no ${name}`);
    return element;
};
const focused = () => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName;
const focus = (element: HTMLElement) => act(async () => element.focus());

const page = (
    <>
        <input aria-label="Name" />
        <button type="button" aria-label="Next week" />
        <Kind />
    </>
);

test.each(['mouse', 'touch', 'pen'] as const)(
    'a pick with the %s gives the focus back to the field',
    async (pointer) => {
        await render(page);
        await focus(named('Name'));
        await pickOption(selectTrigger('Kind'), 'Beta', pointer);
        expect(focused()).toBe('Name');
    },
);

test('a pick leaves the focus on the page when nothing had it', async () => {
    await render(page);
    await pickOption(selectTrigger('Kind'), 'Beta');
    expect(focused()).toBe('BODY');
});

// An open select takes the page's pointer events, so a press on anything outside, its own trigger included, lands on
// the page and only closes it. The list waits for the whole press, a finger's and a pen's click included.
const pressPage = (pointerType: string) =>
    act(async () => {
        const init = { bubbles: true, cancelable: true, button: 0, pointerType };
        document.documentElement.dispatchEvent(new PointerEvent('pointerdown', init));
        document.documentElement.dispatchEvent(new PointerEvent('pointerup', init));
        document.documentElement.click();
    });

test.each([
    ['Escape', () => pressKeyAtFocus('Escape')],
    ['a mouse press outside', () => pressPage('mouse')],
    ['a tap outside', () => pressPage('touch')],
    ['a pen press outside', () => pressPage('pen')],
])('%s closes a list the mouse opened and gives the focus back to the field', async (_way, close) => {
    await render(page);
    await focus(named('Name'));
    await pressTrigger(selectTrigger('Kind'));
    expect(document.querySelectorAll('[role="listbox"]')).toHaveLength(1);
    await close();
    await nextTask();
    expect(document.querySelectorAll('[role="listbox"]')).toHaveLength(0);
    expect(focused()).toBe('Name');
});

test('Enter picks in a list the mouse opened, and the focus goes back to the field', async () => {
    await render(page);
    onPick.mockClear();
    await focus(named('Name'));
    await pressTrigger(selectTrigger('Kind'));
    await pressKeyAtFocus('ArrowDown');
    expect(document.activeElement).toBe(option('Beta'));
    await pressKeyAtFocus('Enter');
    await nextTask();
    expect(onPick.mock.calls).toEqual([['b']]);
    expect(focused()).toBe('Name');
});

// Also after the mouse opened it before: each open counts on its own.
test('a list the keyboard opened gives the focus to its trigger', async () => {
    await render(page);
    await focus(named('Name'));
    await pickOption(selectTrigger('Kind'), 'Beta');
    await focus(selectTrigger('Kind'));
    await pressKeyAtFocus('Enter');
    await pressKeyAtFocus('Enter');
    await nextTask();
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(focused()).toBe('Kind');
});

// The browser focuses the trigger on any button's press, and Radix opens the list on the main one alone.
test('a list the keyboard opened after a right press on its trigger gives the focus to the trigger', async () => {
    await render(page);
    await focus(named('Name'));
    await pressTrigger(selectTrigger('Kind'), 'mouse', 2);
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(focused()).toBe('Kind');
    await pressKeyAtFocus('Enter');
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    await pressKeyAtFocus('Escape');
    await nextTask();
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(focused()).toBe('Kind');
});

test.each(['gone', 'disabled'] as const)(
    'a field that is %s by the close leaves the focus on the page',
    async (fate) => {
        function Page() {
            const [picked, setPicked] = useState(false);
            return (
                <>
                    {!(picked && fate === 'gone') && <input aria-label="Name" disabled={picked} />}
                    <Kind onChange={() => setPicked(true)} />
                </>
            );
        }
        await render(<Page />);
        await focus(named('Name'));
        await pickOption(selectTrigger('Kind'), 'Beta');
        expect(focused()).toBe('BODY');
    },
);

test('a dialog the pick opened keeps the focus, and gives it back to the field as it closes', async () => {
    function Page() {
        const [open, setOpen] = useState(false);
        return (
            <>
                <input aria-label="Name" />
                <Kind onChange={() => setOpen(true)} />
                <Dialog open={open} onOpenChange={setOpen}>
                    <DialogContent aria-describedby={undefined}>
                        <DialogTitle>Beta</DialogTitle>
                        <input aria-label="Inside" />
                    </DialogContent>
                </Dialog>
            </>
        );
    }
    await render(<Page />);
    await focus(named('Name'));
    await pickOption(selectTrigger('Kind'), 'Beta');
    expect(focused()).toBe('Inside');
    await pressKeyAtFocus('Escape');
    await nextTask();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(focused()).toBe('Name');
});

// Such as the calendar's Custom recurrence, which its Repeat select opens over New event.
test.each([
    ['a mouse', () => pickOption(selectTrigger('Kind'), 'Beta')],
    [
        'the keyboard',
        async () => {
            await focus(selectTrigger('Kind'));
            for (const key of ['Enter', 'ArrowDown', 'Enter']) await pressKeyAtFocus(key);
        },
    ],
])('a dialog %s opened from a select in a dialog form gives the focus back to the select', async (_, pick) => {
    function Form() {
        const [open, setOpen] = useState(false);
        return (
            <FormDialog open onOpenChange={() => {}} title="Outer">
                <FormDialogForm changed={false} submitLabel="Save" onSubmit={() => {}}>
                    <input aria-label="Name" />
                    <Kind onChange={() => setOpen(true)} />
                    <FormDialog open={open} onOpenChange={setOpen} title="Beta">
                        <FormDialogForm changed={false} submitLabel="Done" onSubmit={() => {}}>
                            <input aria-label="Inside" />
                        </FormDialogForm>
                    </FormDialog>
                </FormDialogForm>
            </FormDialog>
        );
    }
    await render(<Form />);
    await pick();
    expect(focused()).toBe('Inside');
    await pressKeyAtFocus('Escape');
    await nextTask();
    expect(focused()).toBe('Kind');
});

// The browser sends the rest of the key press to what has the focus by then, where it would submit the dialog's form.
test('Enter on a row that opens a dialog presses nothing in that dialog', async () => {
    await render(page);
    await focus(selectTrigger('Kind'));
    await pressKeyAtFocus('Enter');
    const pressed: boolean[] = [];
    const listen = (event: KeyboardEvent) => pressed.push(event.defaultPrevented);
    window.addEventListener('keydown', listen);
    await pressKeyAtFocus('Enter');
    window.removeEventListener('keydown', listen);
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(pressed).toEqual([true]);
});

test('a select in a dialog gives the focus back inside it, and the dialog still keeps the focus in', async () => {
    await render(
        <>
            <input aria-label="Behind" />
            <Dialog open>
                <DialogContent aria-describedby={undefined}>
                    <DialogTitle>Sort</DialogTitle>
                    <input aria-label="Name" />
                    <Kind />
                </DialogContent>
            </Dialog>
        </>,
    );
    expect(focused()).toBe('Name');
    await pickOption(selectTrigger('Kind'), 'Beta');
    expect(focused()).toBe('Name');
    await focus(named('Behind'));
    expect(focused()).toBe('Name');
});

test('a select in a popover gives the focus back inside it, and the popover stays open', async () => {
    await render(
        <Popover>
            <PopoverTrigger aria-label="Filter" />
            <PopoverContent>
                <input aria-label="Name" />
                <Kind />
            </PopoverContent>
        </Popover>,
    );
    await act(async () => named('Filter').click());
    await nextTask();
    expect(focused()).toBe('Name');
    await pickOption(selectTrigger('Kind'), 'Beta');
    expect(focused()).toBe('Name');
});

// The button a user pressed before the list gets the focus back, so Enter presses it again, as it did before the list
// opened. On the trigger Enter would open the list.
test('Enter after a pick presses the button that had the focus', async () => {
    const next = mock(() => {});
    await render(
        <>
            <button type="button" aria-label="Next week" onClick={next} />
            <Kind />
        </>,
    );
    await focus(named('Next week'));
    await pickOption(selectTrigger('Kind'), 'Beta');
    await act(async () => pressKey(document.activeElement ?? document.body, 'Enter'));
    expect(next).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="listbox"]')).toBeNull();
});

const save = mock(() => {});
const fields = (
    <>
        <input aria-label="Name" />
        <Kind />
    </>
);
const pageForm = (autoFocus: boolean) => (
    <FormShell autoFocus={autoFocus} onSubmit={save}>
        {fields}
    </FormShell>
);
const dialogForm = (
    <FormDialog open onOpenChange={() => {}} title="New">
        <FormDialogForm changed={false} submitLabel="Save" onSubmit={save}>
            {fields}
        </FormDialogForm>
    </FormDialog>
);

// The dialog's box has the focus after a click on its blank part.
test.each([
    ['a page form, from its first field', pageForm(true), 'Name', 'mouse'],
    ['a page form where nothing had the focus', pageForm(false), undefined, 'mouse'],
    ['a page form where nothing had the focus, with a finger', pageForm(false), undefined, 'touch'],
    ['a page form where nothing had the focus, with a pen', pageForm(false), undefined, 'pen'],
    ['a dialog form, from its first field', dialogForm, 'Name', 'mouse'],
    ['a dialog form, from the dialog’s box', dialogForm, 'dialog', 'mouse'],
] as const)('after a pick Cmd+Enter still submits %s', async (_form, form, from, pointer) => {
    await render(form);
    save.mockClear();
    if (from === 'dialog') await focus(document.querySelector<HTMLElement>('[role="dialog"]') ?? document.body);
    else if (from) expect(focused()).toBe(from);
    await pickOption(selectTrigger('Kind'), 'Beta', pointer);
    expect(focused()).toBe('Kind');
    await pressKeyAtFocus('Enter', { metaKey: true });
    await nextTask();
    expect(save).toHaveBeenCalledTimes(1);
});

// Such as Custom recurrence, whose weekdays go as its unit turns to months.
test('after a pick that removes the last focused field Cmd+Enter still submits a dialog form', async () => {
    function Form() {
        const [picked, setPicked] = useState(false);
        return (
            <FormDialog open onOpenChange={() => {}} title="New">
                <FormDialogForm changed={false} submitLabel="Save" onSubmit={save}>
                    <Kind onChange={() => setPicked(true)} />
                    {!picked && <button type="button" aria-label="Monday" />}
                </FormDialogForm>
            </FormDialog>
        );
    }
    await render(<Form />);
    save.mockClear();
    await focus(named('Monday'));
    await pickOption(selectTrigger('Kind'), 'Beta');
    expect(focused()).toBe('Kind');
    await pressKeyAtFocus('Enter', { metaKey: true });
    await nextTask();
    expect(save).toHaveBeenCalledTimes(1);
});

test('after a pick Escape still closes a dialog form', async () => {
    const onOpenChange = mock((_open: boolean) => {});
    await render(
        <FormDialog open onOpenChange={onOpenChange} title="New">
            <FormDialogForm changed={false} submitLabel="Save" onSubmit={save}>
                {fields}
            </FormDialogForm>
        </FormDialog>,
    );
    await pickOption(selectTrigger('Kind'), 'Beta');
    await pressKeyAtFocus('Escape');
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});
