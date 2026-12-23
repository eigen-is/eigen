// Picks a row of a Select the way a person does, since Radix opens it and picks on the pointer events, not on click.
import { field } from '@workspace/ui/test/form-contract';

const rows = () => [...document.querySelectorAll('[role="option"]')];

// Opens the select a label names, and says what it offers.
export async function openOptions(select: string): Promise<(string | null)[]> {
    await pointAt(field(select));
    return rows().map((row) => row.textContent);
}

export async function pickOption(select: string, option: string): Promise<void> {
    await openOptions(select);
    const row = rows().find((o) => o.textContent === option);
    if (!row) throw new Error(`${select} offers no ${option}`);
    await pointAt(row);
}

async function pointAt(element: Element): Promise<void> {
    const { act } = await import('react');
    await act(async () => {
        element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
}
