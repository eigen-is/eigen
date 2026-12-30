// The composer's message box, row by row of what it must keep doing (the numbers are the rows of the box's parity
// list), each written as what is typed or pressed and what is sent. The text it sends is what a room stores: line
// breaks as \n, a person as a mention token, the whole trimmed. A Radix dialog dismisses on Escape from a document
// capture listener, which runs before the box hears the key, so Escape with a list open must close only the list.
import { afterAll, expect, mock, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { RoomMember, SendOutcome } from '@workspace/lib/types/chat';
import type { Reference } from '@workspace/lib/types/owner';
import { formatMention } from '@workspace/lib/validation';
import { deleteBackward, messageBox, pressInBox, shownText, typeInBox } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

// A member is their reference, with the address the lookup gives for them, which a typed target matches.
const ME = testRef('me'.padEnd(32, '0'));
const ADA = testRef('ada'.padEnd(32, '0'));
const GRACE = testRef('grace'.padEnd(32, '0'));
const roomMembers: RoomMember[] = [
    { ref: ADA, email: 'ada@example.com', displayName: 'Ada Lovelace' },
    { ref: GRACE, email: 'grace@example.com', displayName: 'Grace Hopper' },
    { ref: ME, email: 'me@example.com', displayName: 'Me Myself' },
];
const [ada, grace] = [formatMention(ADA), formatMention(GRACE)];
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePerson: (ref?: Reference) => ({
        kind: 'member',
        displayName: roomMembers.find((m) => m.ref === ref)?.displayName ?? '',
        resolvedEmail: '',
        avatarSrc: '',
        isLoading: false,
    }),
}));
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => ({ user: null }), useIsGuest: () => false }));
afterAll(() => {
    mock.module('@workspace/lib/public', () => realPublic);
    mock.module('@workspace/lib/auth', () => realAuth);
});

const { act, createElement, createRef, useState } = await import('react');
const { onMutationError } = await import('@workspace/lib/api-error');
const { Dialog, DialogContent, DialogDescription, DialogTitle } = await import('../../../components/dialog');
const { ChatMessageInput } = await import('../../../components/chat/chat-message-input');
type ChatMessageInputHandle = import('../../../components/chat/chat-message-input').ChatMessageInputHandle;
type InputProps = Parameters<typeof ChatMessageInput>[0];

const inputProps = {
    disabled: false,
    readOnly: false,
    placeholder: 'Reply...',
    roomMembers,
    viewer: ME,
    focusTrigger: 0,
    onAttachClick: () => {},
    driveAttachments: [],
    onRemoveDriveAttachment: () => {},
};

const sendsAll = async (): Promise<SendOutcome> => 'sent';

const listRows = () => [...document.querySelectorAll('li')];
const rowTexts = () => listRows().map((row) => row.textContent ?? '');
const button = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
const emptyBox = { type: 'doc', content: [{ type: 'paragraph' }] };

async function mountInDialog() {
    const closed = { count: 0 };
    const { unmount } = await renderInDocument(
        createElement(
            Dialog,
            {
                open: true,
                onOpenChange: (open: boolean) => {
                    if (!open) closed.count += 1;
                },
            },
            createElement(
                DialogContent,
                null,
                createElement(DialogTitle, null, 'Card'),
                createElement(DialogDescription, null, 'Replies'),
                createElement(ChatMessageInput, { ...inputProps, onSend: sendsAll }),
            ),
        ),
    );
    const box = await messageBox();
    return { closed, box, pressEscape: () => pressInBox(box, 'Escape'), cleanup: unmount };
}

// A send's promise stays open until the test settles it, as on a slow network.
// The composer drops the end of its send's promise chain, and `.then` builds each link with this class, so the last one
// built is what the composer leaves to the runtime.
class WatchedSend<T> extends Promise<T> {
    public static lastLink: Promise<unknown> | null = null;
    public constructor(executor: ConstructorParameters<typeof Promise<T>>[0]) {
        super(executor);
        WatchedSend.lastLink = this;
    }
}

async function mountSending(props: Partial<InputProps> = {}) {
    const sends: {
        content: string;
        files?: File[];
        resolve: (outcome: SendOutcome) => void;
        reject: () => void;
        break: (error: Error) => void;
    }[] = [];
    const onSend = (content: string, files?: File[]) =>
        new WatchedSend<SendOutcome>((resolve, reject) => {
            const rejectToasted = () => {
                const error = new Error('server down');
                onMutationError(error);
                reject(error);
            };
            sends.push({ content, files, resolve, reject: rejectToasted, break: reject });
        });
    const input = createRef<ChatMessageInputHandle>();
    const { unmount } = await renderInDocument(
        createElement(ChatMessageInput, { ...inputProps, onSend, ref: input, ...props }),
    );
    const box = await messageBox();
    const stage = async (file: File) => {
        await act(async () => input.current?.addFiles([file]));
    };
    const send = async (text: string) => {
        await typeInBox(box, text);
        await pressInBox(box, 'Enter');
    };
    return { sends, box, send, stage, cleanup: unmount };
}

// The composer under a host whose props a test changes, as a room's re-render does.
async function mountRerenderable(props: InputProps) {
    let setProps: (next: InputProps) => void = () => {};
    function Host() {
        const [current, set] = useState(props);
        setProps = set;
        return createElement(ChatMessageInput, current);
    }
    const { unmount } = await renderInDocument(createElement(Host));
    return {
        rerender: async (next: InputProps) => {
            await act(async () => setProps(next));
        },
        cleanup: unmount,
    };
}

const photo = new File(['pixels'], 'photo.png', { type: 'image/png' });
const stagedText = () => document.body.textContent ?? '';
const removeAttachment = () =>
    act(async () => document.querySelector<HTMLButtonElement>('button[aria-label^="Remove"]')?.click());
const refusal = () => document.querySelector('[role="alert"]')?.textContent;
const sentTexts = (sends: { content: string }[]) => sends.map((s) => s.content);

test('Escape with the @-mention list open closes the list and keeps the text, not the dialog (23)', async () => {
    const { closed, box, pressEscape, cleanup } = await mountInDialog();
    await typeInBox(box, 'hi @ad');
    expect(listRows()).toHaveLength(1);

    await pressEscape();
    expect(closed.count).toBe(0);
    expect(shownText(box)).toBe('hi @ad');
    expect(listRows()).toHaveLength(0);

    // The list stays closed while that mention is typed on, and the next one opens it again.
    await typeInBox(box, 'a');
    expect(listRows()).toHaveLength(0);
    await typeInBox(box, ' @');
    expect(listRows()).toHaveLength(3);
    await pressEscape();

    await pressEscape();
    expect(closed.count).toBe(1);
    await cleanup();
});

test('Escape with the slash command list open closes the list and keeps the text (27)', async () => {
    const { closed, box, pressEscape, cleanup } = await mountInDialog();
    await typeInBox(box, '/wh');
    expect(listRows().length).toBeGreaterThan(0);
    await pressEscape();
    expect(closed.count).toBe(0);
    expect(shownText(box)).toBe('/wh');
    expect(listRows()).toHaveLength(0);
    await cleanup();
});

test('Escape on an @-mention with no matches closes the dialog (24)', async () => {
    const { closed, box, pressEscape, cleanup } = await mountInDialog();
    await typeInBox(box, 'hi @zed');
    await pressEscape();
    expect(closed.count).toBe(1);
    await cleanup();
});

test('a send clears the box at once, so a second Enter on a slow network sends nothing (6)', async () => {
    const { sends, box, send, stage, cleanup } = await mountSending();
    await stage(photo);
    await send('hello');
    expect(shownText(box)).toBe('');
    expect(stagedText()).not.toContain('photo.png');

    await pressInBox(box, 'Enter');
    expect(sends).toHaveLength(1);
    await cleanup();
});

test('a local command clears its text and keeps the staged files (9)', async () => {
    const { sends, box, send, stage, cleanup } = await mountSending();
    await stage(photo);
    await send('/help');
    await act(async () => sends[0].resolve('ran'));
    expect(shownText(box)).toBe('');
    expect(stagedText()).toContain('photo.png');
    await cleanup();
});

test('a refused command puts its text and the staged files back, unless the next message has begun (9)', async () => {
    const { sends, box, send, stage, cleanup } = await mountSending();
    await stage(photo);
    await send('/invite nobody');
    await act(async () => sends[0].resolve('refused'));
    expect(shownText(box)).toBe('/invite nobody');
    expect(stagedText()).toContain('photo.png');

    await pressInBox(box, 'Enter');
    await typeInBox(box, 'next');
    await act(async () => sends[1].resolve('refused'));
    expect(shownText(box)).toBe('next');
    await cleanup();
});

test('a failed send puts the text and files back, and they send again (7)', async () => {
    const { sends, box, send, stage, cleanup } = await mountSending();
    await stage(photo);
    await send('hello');
    await act(async () => sends[0].reject());
    expect(shownText(box)).toBe('hello');
    expect(stagedText()).toContain('photo.png');

    await pressInBox(box, 'Enter');
    expect(sends[1].content).toBe('hello');
    expect(sends[1].files).toEqual([photo]);
    await cleanup();
});

test('a failed send puts back the person it mentions as a pill, not as bare text (7)', async () => {
    const { sends, box, send, cleanup } = await mountSending();
    await typeInBox(box, 'hi @ad');
    await pressInBox(box, 'Enter');
    await send('see you');
    expect(sentTexts(sends)).toEqual([`hi ${ada} see you`]);
    await act(async () => sends[0].reject());
    expect(shownText(box)).toBe('hi @Ada Lovelace see you');
    await cleanup();
});

test('a failed send no toast told the user about puts the text back and surfaces (8)', async () => {
    const { sends, box, send, cleanup } = await mountSending();
    await send('hello');
    const bug = new Error('a bug in the send handler');
    const surfaced = WatchedSend.lastLink?.catch((error: unknown) => error);
    await act(async () => sends[0].break(bug));
    expect(await surfaced).toBe(bug);
    expect(shownText(box)).toBe('hello');
    await cleanup();
});

test('a failed send leaves the next message alone when the user has started typing it (7)', async () => {
    const { sends, box, send, stage, cleanup } = await mountSending();
    await stage(photo);
    await send('first');
    await typeInBox(box, 'second');
    const otherPhoto = new File(['pixels'], 'other.png', { type: 'image/png' });
    await stage(otherPhoto);
    await act(async () => sends[0].reject());
    expect(shownText(box)).toBe('second');
    expect(stagedText()).toContain('other.png');
    expect(stagedText()).not.toContain('photo.png');
    await cleanup();
});

test('a send that succeeds leaves the box empty, and undo brings nothing back (10)', async () => {
    const { sends, box, send, cleanup } = await mountSending();
    await send('hello');
    await act(async () => sends[0].resolve('sent'));
    expect(shownText(box)).toBe('');
    await act(async () => {
        box.commands.undo();
    });
    expect(shownText(box)).toBe('');
    await cleanup();
});

test('a failed send puts the text back with no undo step of its own', async () => {
    const { sends, box, send, cleanup } = await mountSending();
    await send('hello');
    await act(async () => sends[0].reject());
    await typeInBox(box, '!');
    await act(async () => {
        box.commands.undo();
    });
    expect(shownText(box)).toBe('hello');
    await cleanup();
});

test('what is sent is trimmed, and Shift+Enter breaks the line (2, 3)', async () => {
    const { sends, box, cleanup } = await mountSending();
    await typeInBox(box, '  one');
    await pressInBox(box, 'Enter', { shiftKey: true });
    await typeInBox(box, '\ntwo  ');
    await pressInBox(box, 'Enter');
    expect(sentTexts(sends)).toEqual(['one\n\ntwo']);
    await cleanup();
});

test('Send is offered for text or a staged file, and never while the composer is disabled (4, 5, 38)', async () => {
    const empty = await mountSending();
    expect(button('Send')?.disabled).toBe(true);
    await typeInBox(empty.box, '   ');
    expect(button('Send')?.disabled).toBe(true);
    await typeInBox(empty.box, 'x');
    expect(button('Send')?.disabled).toBe(false);
    await empty.cleanup();

    const staged = await mountSending();
    await staged.stage(photo);
    expect(button('Send')?.disabled).toBe(false);
    await staged.cleanup();

    const disabled = await mountSending({ disabled: true });
    await typeInBox(disabled.box, 'still typing');
    expect(shownText(disabled.box)).toBe('still typing');
    expect(button('Send')?.disabled).toBe(true);
    expect(button('Add attachment')?.disabled).toBe(true);
    await pressInBox(disabled.box, 'Enter');
    expect(disabled.sends).toHaveLength(0);
    await disabled.cleanup();
});

test('the host hears once that the box holds something unsent, and once that it is gone', async () => {
    const heard: boolean[] = [];
    const typed = await mountSending({ onDraftChange: (hasDraft) => heard.push(hasDraft) });
    await typeInBox(typed.box, 'a repl');
    await typeInBox(typed.box, 'y');
    expect(heard).toEqual([true]);
    await pressInBox(typed.box, 'Enter');
    expect(heard).toEqual([true, false]);
    await typed.stage(photo);
    await typed.cleanup();
    expect(heard).toEqual([true, false, true, false]);
});

test('the Send button sends what the box holds', async () => {
    const { sends, box, cleanup } = await mountSending();
    await typeInBox(box, 'by button');
    await act(async () => button('Send')?.click());
    expect(sentTexts(sends)).toEqual(['by button']);
    await cleanup();
});

test('a read-only composer shows no box, only the line that says why (39)', async () => {
    const { unmount } = await renderInDocument(
        createElement(ChatMessageInput, { ...inputProps, readOnly: true, onSend: sendsAll }),
    );
    expect(document.querySelector('.ProseMirror')).toBeNull();
    expect(document.body.textContent).toContain('You have read-only access to this chat');
    await unmount();
});

test('the box is named and shows its placeholder while empty (40)', async () => {
    const { box, cleanup } = await mountSending();
    expect(box.view.dom.getAttribute('aria-label')).toBe('Reply...');
    expect(box.view.dom.getAttribute('data-placeholder')).toBe('Reply...');
    await cleanup();
});

test('the box says it takes several lines, and a pill is read by the name it shows', async () => {
    const { box, cleanup } = await mountSending();
    expect(box.view.dom.getAttribute('aria-multiline')).toBe('true');
    await typeInBox(box, '@ad');
    await pressInBox(box, 'Tab');
    expect(shownText(box)).toBe('@Ada Lovelace ');
    expect(box.view.dom.querySelectorAll('[aria-label]')).toHaveLength(0);
    await cleanup();
});

test('the box takes the focus as it opens unless the host turns that off, and on each new focus trigger (13, 14)', async () => {
    const opened = await mountSending();
    expect(document.activeElement).toBe(opened.box.view.dom);
    await opened.cleanup();

    const elsewhere = document.createElement('button');
    document.body.append(elsewhere);
    elsewhere.focus();
    const props = { ...inputProps, autoFocus: false, onSend: sendsAll };
    const host = await mountRerenderable(props);
    const box = await messageBox();
    expect(document.activeElement).toBe(elsewhere);
    // A trigger that changes hands the focus back, as when an edit of a message ends.
    await host.rerender({ ...props, focusTrigger: 1 });
    expect(document.activeElement).toBe(box.view.dom);
    await host.cleanup();
    elsewhere.remove();
});

test('a send keeps the focus in the box (12)', async () => {
    const { box, send, cleanup } = await mountSending();
    await send('hello');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(document.activeElement).toBe(box.view.dom);
    await cleanup();
});

test('the @ list opens at the caret, after a space, a comma or a period, never inside an address (18)', async () => {
    const { box, cleanup } = await mountSending();
    await typeInBox(box, 'mail ada@ex');
    expect(listRows()).toHaveLength(0);
    await act(async () => {
        box.commands.setContent(emptyBox);
    });
    await typeInBox(box, 'see you later');
    // The caret goes back before "later", as a click there puts it.
    await act(async () => {
        box.commands.setTextSelection(1 + 'see you '.length);
    });
    await typeInBox(box, '@gr');
    expect(rowTexts()).toHaveLength(1);
    expect(rowTexts()[0]).toContain('Grace Hopper');
    for (const before of [',', '.']) {
        await act(async () => {
            box.commands.setContent(emptyBox);
        });
        await typeInBox(box, `hi${before}@ad`);
        expect(listRows()).toHaveLength(1);
    }
    await cleanup();
});

test('the @ list holds the members whose name or address holds the query, the user too (19)', async () => {
    const { box, cleanup } = await mountSending();
    await typeInBox(box, '@HOP');
    expect(rowTexts()).toHaveLength(1);
    expect(rowTexts()[0]).toContain('Grace Hopper');
    await typeInBox(box, ' @me');
    expect(rowTexts()).toHaveLength(1);
    expect(rowTexts()[0]).toContain('Me Myself');
    await cleanup();
});

test('a pick hands on the member it shows, also of two members whose address the lookup left empty', async () => {
    const [xavier, yolanda] = [testRef('xavier'.padEnd(32, '0')), testRef('yolanda'.padEnd(32, '0'))];
    const withoutAddress: RoomMember[] = [
        ...roomMembers,
        { ref: xavier, email: '', displayName: 'Xavier One' },
        { ref: yolanda, email: '', displayName: 'Yolanda Two' },
    ];
    const { sends, box, send, cleanup } = await mountSending({ roomMembers: withoutAddress });
    await typeInBox(box, '@');
    expect(rowTexts()).toHaveLength(withoutAddress.length);
    await typeInBox(box, 'yol');
    await pressInBox(box, 'Tab');
    await send('hi');
    await typeInBox(box, '/whisper yol');
    await pressInBox(box, 'Tab');
    await send('psst');
    const yo = formatMention(yolanda);
    expect(sentTexts(sends)).toEqual([`${yo} hi`, `/whisper ${yo} psst`]);
    await cleanup();
});

test('a query that is a whole member address shows no list (20)', async () => {
    const { box, cleanup } = await mountSending();
    await typeInBox(box, '@ada@example.com');
    expect(listRows()).toHaveLength(0);
    await cleanup();
});

test('arrows move the pick, and Tab, Enter and Shift+Enter each pick (21, 25)', async () => {
    const { sends, box, cleanup } = await mountSending();
    await typeInBox(box, '@');
    await pressInBox(box, 'ArrowDown');
    await pressInBox(box, 'ArrowDown');
    await pressInBox(box, 'ArrowUp');
    await pressInBox(box, 'Tab');
    await typeInBox(box, '@a');
    await pressInBox(box, 'Enter');
    await typeInBox(box, '@gr');
    await pressInBox(box, 'Enter', { shiftKey: true });
    expect(sends).toHaveLength(0);
    await pressInBox(box, 'Enter');
    expect(sentTexts(sends)).toEqual([`${grace} ${ada} ${grace}`]);
    await cleanup();
});

test('a picked person shows as their name and is sent as the token of their reference (25)', async () => {
    const { sends, box, cleanup } = await mountSending();
    await typeInBox(box, 'thanks @ad');
    await pressInBox(box, 'Tab');
    expect(shownText(box)).toBe('thanks @Ada Lovelace ');
    await typeInBox(box, '!');
    await pressInBox(box, 'Enter');
    expect(sentTexts(sends)).toEqual([`thanks ${ada} !`]);
    await cleanup();
});

test('a pill copied out of the box as plain text is @ and its name', async () => {
    const { box, cleanup } = await mountSending();
    await typeInBox(box, 'thanks @ad');
    await pressInBox(box, 'Tab');
    await typeInBox(box, 'for it');
    expect(box.getText()).toBe('thanks @Ada Lovelace for it');
    await cleanup();
});

test('an @ with no match passes Enter through, so it sends as typed (22)', async () => {
    const { sends, send, cleanup } = await mountSending();
    await send('ping @foo');
    expect(sentTexts(sends)).toEqual(['ping @foo']);
    await cleanup();
});

test('a mouse pick keeps the focus in the box (26)', async () => {
    const { box, cleanup } = await mountSending();
    await typeInBox(box, '@gr');
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    await act(async () => listRows()[0]?.dispatchEvent(press));
    expect(press.defaultPrevented).toBe(true);
    expect(shownText(box)).toBe('@Grace Hopper ');
    expect(document.activeElement).toBe(box.view.dom);
    await cleanup();
});

test('a pill has its own edges, so text typed straight against it is sent as typed', async () => {
    const { sends, box, cleanup } = await mountSending();
    const pick = async (query: string) => {
        await typeInBox(box, query);
        await pressInBox(box, 'Tab');
    };
    // Each time the space the pick added is deleted, so what is typed next touches the pill.
    await pick('@ad');
    await deleteBackward(box);
    await typeInBox(box, 's');
    await pressInBox(box, 'Enter');

    await pick('@ad');
    await deleteBackward(box);
    await typeInBox(box, ', can you?');
    await pressInBox(box, 'Enter');

    await pick('@ad');
    await act(async () => {
        box.commands.setTextSelection(1);
    });
    await typeInBox(box, 'hi');
    await pressInBox(box, 'Enter');

    await pick('@ad');
    await deleteBackward(box);
    await typeInBox(box, ').');
    await act(async () => {
        box.commands.setTextSelection(1);
    });
    await typeInBox(box, '(');
    await pressInBox(box, 'Enter');
    expect(sentTexts(sends)).toEqual([`${ada}s`, `${ada}, can you?`, `hi${ada}`, `(${ada}).`]);
    await cleanup();
});

test('Backspace right after a pill removes it whole', async () => {
    const { sends, box, cleanup } = await mountSending();
    await typeInBox(box, 'hi @gr');
    await pressInBox(box, 'Tab');
    await deleteBackward(box);
    const backspace = await pressInBox(box, 'Backspace');
    expect(backspace.defaultPrevented).toBe(true);
    expect(shownText(box)).toBe('hi ');
    await typeInBox(box, 'there');
    await pressInBox(box, 'Enter');
    expect(sentTexts(sends)).toEqual(['hi there']);
    await cleanup();
});

test('the command list opens on a prefix of any alias, each command once, and a pick fills it in (27, 28)', async () => {
    const { sends, box, cleanup } = await mountSending();
    await typeInBox(box, '/tel');
    expect(rowTexts()).toHaveLength(1);
    expect(rowTexts()[0]).toContain('/whisper');
    await pressInBox(box, 'Tab');
    expect(shownText(box)).toBe('/whisper ');
    await act(async () => {
        box.commands.setContent(emptyBox);
    });
    await typeInBox(box, '/hel');
    await pressInBox(box, 'Enter');
    expect(shownText(box)).toBe('/help');
    expect(listRows()).toHaveLength(0);
    await pressInBox(box, 'Enter');
    expect(sentTexts(sends)).toEqual(['/help']);
    await cleanup();
});

test('after /whisper the members but the user complete the target as a pill, and the text goes on (29, 30)', async () => {
    const { sends, box, cleanup } = await mountSending();
    await typeInBox(box, '/whisper ');
    expect(rowTexts()).toHaveLength(2);
    expect(rowTexts().some((row) => row.includes('Me Myself'))).toBe(false);
    await typeInBox(box, 'gr');
    await pressInBox(box, 'Enter');
    expect(shownText(box)).toBe('/whisper @Grace Hopper ');
    await typeInBox(box, 'psst');
    await pressInBox(box, 'Enter');
    expect(sentTexts(sends)).toEqual([`/whisper ${grace} psst`]);
    await cleanup();
});

test('an emote takes its target from the members, as a pill with no space after (29, 30)', async () => {
    const { sends, box, cleanup } = await mountSending();
    await typeInBox(box, '/wave ad');
    await pressInBox(box, 'Tab');
    expect(shownText(box)).toBe('/wave @Ada Lovelace');
    await pressInBox(box, 'Enter');
    expect(sentTexts(sends)).toEqual([`/wave ${ada}`]);
    await cleanup();
});

test('an emote with nobody after it is sent as typed', async () => {
    const { sends, send, cleanup } = await mountSending();
    await send('/wave');
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(sentTexts(sends)).toEqual(['/wave']);
    await cleanup();
});

test('/inspect takes a member as a pill, also one typed as their address', async () => {
    const { sends, box, cleanup } = await mountSending();
    await typeInBox(box, '/inspect gr');
    await pressInBox(box, 'Tab');
    expect(shownText(box)).toBe('/inspect @Grace Hopper');
    await pressInBox(box, 'Enter');
    await typeInBox(box, '/look grace@example.com');
    await pressInBox(box, 'Enter');
    expect(sentTexts(sends)).toEqual([`/inspect ${grace}`, `/look ${grace}`]);
    await cleanup();
});

test('after /invite the @ list puts in the address as text, not a pill', async () => {
    const { sends, box, cleanup } = await mountSending();
    await typeInBox(box, '/invite @gr');
    await pressInBox(box, 'Tab');
    expect(shownText(box)).toBe('/invite grace@example.com ');
    await pressInBox(box, 'Enter');
    expect(sentTexts(sends)).toEqual(['/invite grace@example.com']);
    await cleanup();
});

test('in `/whisper @ad` Tab picks the target, not an @-mention (31)', async () => {
    const { box, cleanup } = await mountSending();
    await typeInBox(box, '/whisper @ad');
    await pressInBox(box, 'Tab');
    expect(shownText(box)).toBe('/whisper @Ada Lovelace ');
    await cleanup();
});

test('a typed whisper target of a member becomes a pill on the space after it', async () => {
    const { sends, box, cleanup } = await mountSending();
    await typeInBox(box, '/whisper GRACE@example.com ');
    expect(shownText(box)).toBe('/whisper @Grace Hopper ');
    await typeInBox(box, 'hi');
    await pressInBox(box, 'Enter');
    expect(sentTexts(sends)).toEqual([`/whisper ${grace} hi`]);
    await cleanup();
});

// A guest's address reads in letters, and a member's account keeps the xn-- form.
test('a typed whisper target becomes a pill in either spelling of its domain', async () => {
    const { sends, send, cleanup } = await mountSending({
        roomMembers: [
            { ref: ADA, email: 'ada@münchen.de', displayName: 'Ada Lovelace' },
            { ref: GRACE, email: 'grace@xn--bcher-kva.example', displayName: 'Grace Hopper' },
        ],
    });
    await send('/whisper ada@xn--mnchen-3ya.de hi');
    await send('/whisper grace@bücher.example hi');
    expect(sentTexts(sends)).toEqual([`/whisper ${ada} hi`, `/whisper ${grace} hi`]);
    await cleanup();
});

test('a typed target made a pill keeps the space after it, before what is typed next', async () => {
    const { sends, box, cleanup } = await mountSending();
    for (const [typed, shown] of [
        ['/whisper ada@example.com ?ok', '/whisper @Ada Lovelace ?ok'],
        ['/whisper ada@example.com hi', '/whisper @Ada Lovelace hi'],
        ['/wave ada@example.com !', '/wave @Ada Lovelace !'],
    ]) {
        await typeInBox(box, typed);
        expect(shownText(box)).toBe(shown);
        await pressInBox(box, 'Enter');
    }
    expect(sentTexts(sends)).toEqual([`/whisper ${ada} ?ok`, `/whisper ${ada} hi`, `/wave ${ada} !`]);
    await cleanup();
});

test('a typed emote target of a member becomes a pill on Enter at the latest', async () => {
    const { sends, box, send, cleanup } = await mountSending();
    await act(async () => {
        box.commands.insertContent({ type: 'text', text: '/wave ada@example.com' });
    });
    expect(shownText(box)).toBe('/wave ada@example.com');
    await send('');
    expect(sentTexts(sends)).toEqual([`/wave ${ada}`]);
    await act(async () => sends[0].reject());
    expect(shownText(box)).toBe('/wave @Ada Lovelace');
    await cleanup();
});

test('a typed target that matches nobody in the chat refuses the send, keeps the text and says why', async () => {
    const { sends, box, send, cleanup } = await mountSending();
    await send('/whisper zed@example.com hi');
    expect(sends).toHaveLength(0);
    expect(shownText(box)).toBe('/whisper zed@example.com hi');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('zed@example.com');
    // The next change clears the reason.
    await typeInBox(box, '!');
    expect(document.querySelector('[role="alert"]')).toBeNull();
    await cleanup();
});

test('an address typed in the body of a message stays text', async () => {
    const { sends, box, cleanup } = await mountSending();
    await typeInBox(box, 'mail ada@example.com later');
    expect(shownText(box)).toBe('mail ada@example.com later');
    await pressInBox(box, 'Enter');
    expect(sentTexts(sends)).toEqual(['mail ada@example.com later']);
    await cleanup();
});

test('the host hears a key the lists left, with the text, before Enter sends (1, 42)', async () => {
    const heard: { key: string; text: string }[] = [];
    const onKeyDown = (event: KeyboardEvent, text: string) => {
        heard.push({ key: event.key, text });
        return event.key === 'ArrowUp' ? true : undefined;
    };
    const { sends, box, cleanup } = await mountSending({ onKeyDown });
    await pressInBox(box, 'ArrowUp');
    await typeInBox(box, 'hi @a');
    await pressInBox(box, 'ArrowDown');
    await typeInBox(box, 'x');
    await pressInBox(box, 'Enter');
    expect(heard).toEqual([
        { key: 'ArrowUp', text: '' },
        { key: 'Enter', text: 'hi @ax' },
    ]);
    expect(sentTexts(sends)).toEqual(['hi @ax']);
    await cleanup();
});

test('a staged file can be removed from its chip before the send (37)', async () => {
    const { sends, box, stage, cleanup } = await mountSending();
    await stage(photo);
    await removeAttachment();
    expect(stagedText()).not.toContain('photo.png');
    await typeInBox(box, 'no file');
    await pressInBox(box, 'Enter');
    expect(sends[0].files).toBeUndefined();
    await cleanup();
});

test.each([
    ['/whisper ada@example.com hi', `/whisper ${ada} hi`],
    ['/TELL ada@example.com hi', `/TELL ${ada} hi`],
    ['/reply hi', '/reply hi'],
])('%s with a staged file is not sent and says why, until the file is removed', async (typed, sent) => {
    const { sends, box, stage, cleanup } = await mountSending();
    await stage(photo);
    await typeInBox(box, typed);
    const shown = shownText(box);
    expect(refusal()).toBe("A whisper can't carry files. Remove them to send it.");
    expect(button('Send')?.disabled).toBe(true);
    await pressInBox(box, 'Enter');
    expect(sends).toHaveLength(0);
    expect(shownText(box)).toBe(shown);
    expect(stagedText()).toContain('photo.png');

    await removeAttachment();
    expect(refusal()).toBeUndefined();
    await pressInBox(box, 'Enter');
    expect(sends.map(({ content, files }) => ({ content, files }))).toEqual([{ content: sent, files: undefined }]);
    await cleanup();
});

test('a whisper beside a file attached from Drive is not sent, and as a plain message it is', async () => {
    const { sends, box, cleanup } = await mountSending({ driveAttachments: ['report.pdf'] });
    await typeInBox(box, '/reply hi');
    expect(refusal()).toContain("can't carry files");
    await pressInBox(box, 'Enter');
    expect(sends).toHaveLength(0);

    await act(async () => {
        box.commands.setContent(emptyBox);
    });
    await typeInBox(box, 'hi');
    expect(refusal()).toBeUndefined();
    await pressInBox(box, 'Enter');
    expect(sentTexts(sends)).toEqual(['hi']);
    await cleanup();
});

test('the box keeps the look of the field it replaced, and grows to five lines before it scrolls (16, 17)', async () => {
    const { box, cleanup } = await mountSending();
    const classes = box.view.dom.className;
    const looks = [
        'rounded-lg',
        'border',
        'text-sm',
        '[&_p]:leading-[1.125]!',
        'min-h-[40px]',
        'max-h-[120px]',
        'overflow-y-auto',
    ];
    for (const look of looks) {
        expect(classes).toContain(look);
    }
    await cleanup();
});

test('the attach button is a named, flat icon button in the text color', async () => {
    const { unmount } = await renderInDocument(createElement(ChatMessageInput, { ...inputProps, onSend: sendsAll }));
    const attach = document.querySelector('button[aria-label="Add attachment"]');
    expect(attach).not.toBeNull();
    expect(attach?.className).not.toContain('text-muted-foreground');
    await unmount();
});

test('the send button is named for what it does', async () => {
    const { unmount } = await renderInDocument(createElement(ChatMessageInput, { ...inputProps, onSend: sendsAll }));
    expect(document.querySelector('button[aria-label="Send"]')).not.toBeNull();
    await unmount();
});

// The clipboard as a browser hands it to a paste: its text, its html and its files. happy-dom's clipboard takes only
// its own files.
const pastedFile = (name: string) => new window.File(['pixels'], name, { type: 'image/png' });
function paste(box: { view: { dom: HTMLElement } }, data: { text?: string; html?: string; files?: File[] }) {
    const clipboardData = new DataTransfer();
    if (data.text !== undefined) clipboardData.setData('text/plain', data.text);
    if (data.html !== undefined) clipboardData.setData('text/html', data.html);
    for (const file of data.files ?? []) clipboardData.items.add(file);
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData });
    return act(async () => {
        box.view.dom.dispatchEvent(event);
    });
}

test('pasted text keeps its blank lines, and pasted rich html arrives as its plain text (34)', async () => {
    const { sends, box, cleanup } = await mountSending();
    await paste(box, { text: 'one\n\ntwo' });
    await pressInBox(box, 'Enter');
    await paste(box, { text: 'Bold and a list', html: '<p><b>Bold</b> and</p><ul><li>a list</li></ul>' });
    await pressInBox(box, 'Enter');
    expect(sentTexts(sends)).toEqual(['one\n\ntwo', 'Bold and\na list']);
    await cleanup();
});

test('a mention pasted from another TipTap app arrives as its text, not as an empty pill', async () => {
    const { sends, box, cleanup } = await mountSending();
    await paste(box, {
        text: 'hi @Bob there',
        html: '<p>hi <span data-type="mention" data-id="1">@Bob</span> there</p>',
    });
    expect(shownText(box)).toBe('hi @Bob there');
    await pressInBox(box, 'Enter');
    expect(sentTexts(sends)).toEqual(['hi @Bob there']);
    await cleanup();
});

test('a pasted file is staged and kept out of the text, and text pasted with files goes in beside them (33)', async () => {
    const { sends, box, cleanup } = await mountSending();
    await paste(box, { files: [pastedFile('photo.png')] });
    expect(stagedText()).toContain('photo.png');
    expect(shownText(box)).toBe('');
    await paste(box, { text: 'cells', files: [pastedFile('cells.png')] });
    expect(shownText(box)).toBe('cells');
    await pressInBox(box, 'Enter');
    expect(sends[0].files?.map((file) => file.name)).toEqual(['photo.png', 'cells.png']);
    await cleanup();
});
