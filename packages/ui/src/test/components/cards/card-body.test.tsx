// Ticking the last box of a card's checklist celebrates: once per opening, only for a list of two or more,
// only on the tick itself, and never with the setting off. The chance is forced to win throughout. Each click
// is saved and drawn again, as a card's parent does, which replaces the boxes in the page. A closed card is an
// unmounted one, as in a dialog. An opened card reads as every opened item does: its block, its meta line, then its
// sections.
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import type { UserSettings } from '@workspace/lib/types/settings';
import { installHappyDom } from '../../happy-dom';

const window = installHappyDom();

let settings: UserSettings = {};
const realSpace = await import('@workspace/lib/space');
mock.module('@workspace/lib/space', () => ({
    ...realSpace,
    useSpaceSettings: () => ({ data: settings }),
}));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const confetti = await import('../../../components/celebrate/confetti-burst');
const { CardDialogActions } = await import('../../../components/cards/card-dialog-actions');
const { CardBody } = await import('../../../components/cards/card-body');

const burst = spyOn(confetti, 'burstConfetti').mockImplementation(() => {});
const roll = spyOn(Math, 'random').mockReturnValue(0);
// A spy outlives its file, so later files get the real ones back.
afterAll(() => {
    burst.mockRestore();
    roll.mockRestore();
});

const item = (checked: boolean, text: string) =>
    `<li data-checked="${checked}" data-type="taskItem"><label><input type="checkbox"${checked ? ' checked' : ''}></label><div><p>${text}</p></div></li>`;
const twoItems = `<ul data-type="taskList">${item(true, 'Buy paint')}${item(false, 'Paint the shed')}</ul>`;

let root = createRoot(document.createElement('div'));
let saved = '';

function render(open: boolean, description: string) {
    saved = description;
    act(() =>
        root.render(
            open
                ? createElement(CardBody, {
                      title: 'Shed',
                      description,
                      canWrite: true,
                      onDescriptionChange: (html: string) => {
                          saved = html;
                      },
                  })
                : null,
        ),
    );
}

function click(text: string) {
    const li = [...document.querySelectorAll('li[data-checked]')].find((el) => el.textContent === text);
    act(() => li?.querySelector('input')?.click());
    render(true, saved);
}

beforeEach(() => {
    settings = {};
    burst.mockClear();
    window.happyDOM.settings.device.prefersReducedMotion = 'no-preference';
    const container = document.createElement('div');
    document.body.replaceChildren(container);
    root = createRoot(container);
    render(false, twoItems);
});
afterEach(() => act(() => root.unmount()));

test('the tick that completes the list celebrates from that box', () => {
    render(true, twoItems);
    click('Paint the shed');
    expect(burst).toHaveBeenCalledTimes(1);
});

test('under reduced motion the ticked box glows, the one in the page after the description is drawn again', () => {
    window.happyDOM.settings.device.prefersReducedMotion = 'reduce';
    render(true, twoItems);
    click('Paint the shed');
    expect(burst).not.toHaveBeenCalled();
    const glowing = [...document.querySelectorAll('input')].filter((box) => box.getAnimations().length > 0);
    expect(glowing.map((box) => box.closest('li')?.textContent)).toEqual(['Paint the shed']);
});

test('unticking does not celebrate', () => {
    render(true, `<ul data-type="taskList">${item(true, 'Buy paint')}${item(true, 'Paint the shed')}</ul>`);
    click('Paint the shed');
    expect(burst).not.toHaveBeenCalled();
});

test('a tick that leaves a box open does not celebrate', () => {
    render(true, `<ul data-type="taskList">${item(false, 'Buy paint')}${item(false, 'Paint the shed')}</ul>`);
    click('Paint the shed');
    expect(burst).not.toHaveBeenCalled();
});

test('re-completing in the same opening does not celebrate again, a new opening does', () => {
    render(true, twoItems);
    click('Paint the shed');
    click('Paint the shed');
    click('Paint the shed');
    expect(burst).toHaveBeenCalledTimes(1);

    render(false, twoItems);
    render(true, twoItems);
    click('Paint the shed');
    expect(burst).toHaveBeenCalledTimes(2);
});

test('a one-item list does not celebrate', () => {
    render(true, `<ul data-type="taskList">${item(false, 'Paint the shed')}</ul>`);
    click('Paint the shed');
    expect(burst).not.toHaveBeenCalled();
});

test('a tick whose save never lands does not celebrate a later edit after the dialog closed', () => {
    render(true, twoItems);
    const li = [...document.querySelectorAll('li[data-checked]')].find((el) => el.textContent === 'Paint the shed');
    act(() => li?.querySelector('input')?.click());
    // The save failed, so the parent never draws the ticked list. The dialog closes and opens again, and
    // then a peer's edit reaches the card.
    render(false, twoItems);
    render(true, twoItems);
    render(true, `<ul data-type="taskList">${item(true, 'Buy paint')}${item(false, 'Paint the fence')}</ul>`);
    expect(burst).not.toHaveBeenCalled();
});

test('the setting off does not celebrate', () => {
    settings = { celebrations: false };
    render(true, twoItems);
    click('Paint the shed');
    expect(burst).not.toHaveBeenCalled();
});

test("the card's actions are named buttons", () => {
    act(() => root.render(createElement(CardDialogActions, { onEdit: () => {} })));
    expect(document.querySelector('button[aria-label="Edit"]')).not.toBeNull();
});

test('an opened card is its block with title and text, then its meta line, then its attachments under a caption', () => {
    act(() =>
        root.render(
            createElement(CardBody, {
                title: 'Shed',
                description: '<p>Paint it green</p>',
                meta: 'Created by Ada',
                attachments: createElement('span', null, 'plan.pdf'),
            }),
        ),
    );
    const body = document.body.firstElementChild?.firstElementChild;
    expect(body?.className).toBe('app-gutter');
    const [block, meta, attachments] = [...(body?.children ?? [])];
    expect(block?.className).toContain('eigen-block');
    expect(block?.querySelector('h2')?.textContent).toBe('Shed');
    expect(block?.textContent).toBe('ShedPaint it green');
    expect(meta?.textContent).toBe('Created by Ada');
    expect(attachments?.tagName).toBe('SECTION');
    expect(attachments?.textContent).toBe('Attachmentsplan.pdf');
});

test("a click on the block reveals the card's anchor, and a tick of its box or a link in its text does not", () => {
    let reveals = 0;
    act(() =>
        root.render(
            createElement(CardBody, {
                title: 'Shed',
                description: `${twoItems}<p><a href="#plan">plan</a></p>`,
                canWrite: true,
                onDescriptionChange: () => {},
                onBlockClick: () => {
                    reveals += 1;
                },
            }),
        ),
    );
    act(() => document.querySelector('a')?.click());
    act(() => document.querySelector('input')?.click());
    expect(reveals).toBe(0);
    act(() => document.querySelector('h2')?.click());
    expect(reveals).toBe(1);
});
