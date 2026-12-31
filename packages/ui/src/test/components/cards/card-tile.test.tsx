// The assignee's avatar on a card is muted like the rest of the footer, unless the card is open and assigned to the
// person looking at it, by their reference: then it stands out in full color, ringed in the app's color. The unread
// dot leads the footer, also on a card with no replies yet, such as one you were just assigned. A tile is one square
// eigen-block, and a description fades only where it is cut off.
import { expect, mock, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { Reference } from '@workspace/lib/types/owner';
import { installHappyDom } from '../../happy-dom';
import { readAloud } from '../../read-aloud';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const ME = testRef('me'.padEnd(32, '0'));
const realAuth = await import('@workspace/lib/auth');
let me: Reference | undefined = ME;
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useMyReference: () => me }));
mock.module('../../../components/comments/member-avatar', () => ({
    MemberAvatar: ({ className }: { className?: string }) => <span data-testid="avatar" className={className} />,
}));

const { CardTile } = await import('../../../components/cards/card-tile');

async function avatarClasses(assignee: Reference, resolved = false) {
    const { container } = await renderInDocument(<CardTile title="A card" assignee={assignee} resolved={resolved} />);
    return container.querySelector('[data-testid="avatar"]')?.className ?? '';
}

test('a resolved card assigned to you is muted like any other, since nothing is left to do on it', async () => {
    me = ME;
    const classes = await avatarClasses(ME, true);
    expect(classes).toContain('opacity-50');
    expect(classes).not.toContain('ring-');
});

test('a card assigned to you shows the avatar unmuted, ringed in the app color', async () => {
    me = ME;
    const classes = await avatarClasses(ME);
    expect(classes).toContain('ring-(--app-current-color)');
    expect(classes).not.toContain('opacity-50');
});

test("a card assigned to someone else keeps the avatar muted, and so does anyone's when signed out", async () => {
    me = ME;
    const someoneElse = await avatarClasses(testRef('other'.padEnd(32, '0')));
    expect(someoneElse).toContain('opacity-50');
    expect(someoneElse).not.toContain('ring-');

    me = undefined;
    const signedOut = await avatarClasses(ME);
    expect(signedOut).toContain('opacity-50');
    expect(signedOut).not.toContain('ring-');
});

// Old Anna is deleted and new Anna gets her address: a card that holds old Anna by address is not on new Anna's plate.
test("a card assigned to the viewer's address in older data is not ringed for the member", async () => {
    me = ME;
    const classes = await avatarClasses(testRef('me@example.com'));
    expect(classes).toContain('opacity-50');
    expect(classes).not.toContain('ring-');
});

test('the unread dot leads the footer, before the replies, and stays unmuted', async () => {
    const { container } = await renderInDocument(<CardTile title="A card" unread replyCount={2} />);
    const footer = container.querySelector('p');
    expect(footer?.firstElementChild?.className).toContain('bg-destructive');
    expect(footer?.firstElementChild?.className).not.toContain('opacity-50');
    expect(footer?.firstElementChild?.className).not.toContain('absolute');
    expect(readAloud(container)).toEqual(['A card', 'Unread', '2', ' ', 'replies']);
});

test('an unread card with no replies still shows the dot, and a read one has no footer', async () => {
    const unread = await renderInDocument(<CardTile title="A card" unread />);
    expect(unread.container.querySelector('p > .bg-destructive')).not.toBeNull();
    const read = await renderInDocument(<CardTile title="A card" />);
    expect(read.container.querySelector('p')).toBeNull();
});

test('a tile is one square eigen-block, with no corner or shadow of its own but the color stripe', async () => {
    for (const color of [undefined, '#fde68a']) {
        const { container } = await renderInDocument(<CardTile title="A card" color={color} />);
        const classes = container.firstElementChild?.className.split(' ') ?? [];
        expect(classes).toContain('eigen-block');
        expect(classes.filter((c) => /^(rounded|shadow(?!-\[inset))/.test(c))).toEqual([]);
    }
});

// A Tailwind step is 0.25rem. A fade in percent would follow the text's own height and dim a line that is whole.
test('a description fades out at the height it is cut off at, however short it is', async () => {
    const { container } = await renderInDocument(<CardTile title="A card" description="<p>One line</p>" />);
    const classes = container.querySelector('p')?.parentElement?.className ?? '';
    const cutAtRem = Number(classes.match(/max-h-(\d+)/)?.[1]) / 4;
    const [, fadesFrom, goneAt] = classes.match(/mask-image:.*black_([\d.]+)rem,transparent_([\d.]+)rem/) ?? [];
    expect(Number(goneAt)).toBe(cutAtRem);
    // The last of the text-xs lines, 1rem high.
    expect(Number(fadesFrom)).toBe(cutAtRem - 1);
});
