// The New chat wizard keeps the dialog contract on its second step, where Create makes the chat. It opens on the people
// field, and its second step on the name, selected. A person typed but not added counts as a change and is added by
// Next, and the user's own address says why it can't be added. A name another chat there has is said under the name,
// which gets the focus. It lists each picked person with an × that removes them, and with a team picked it shows the
// team, by its picture, with an × of its own. A screen reader hears each × by what it removes, never a row of bare
// "Remove"s, and a click removes only that one. A mouse user sees each × on hover only, and Tab reaches and shows it.
// The Location bar of the second step is a button that opens the folder browser, and a chat made after that goes into
// the folder it shows. A typed address that is one of the user's contacts names the chat by the contact's name. Every
// opening starts clean, and with the people its caller names.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { ChatMatch } from '@workspace/lib/types/chat';
import type { Contact } from '@workspace/lib/types/contact';
import { DRIVE_MIME_FOLDER } from '@workspace/lib/types/drive';
import { closingDialog, holdClosingDialogs } from '../../closing-dialog';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument, unmountAllRoots } from '../../render-in-document';

installHappyDom();

const DESIGN_TEAM = {
    id: 'design0123456789abcdefghijklmnop',
    name: 'Design',
    mounts: [{ id: 'design-drive', rootPathId: 'design-root' }],
    members: [{ ref: 'bob00000000000000000000000000000', email: 'bob@test.eigen.is', name: 'Bob' }],
};
// A real 32-character id, because the contact suggestions read the user's own reference.
const ME_ID = 'me000000000000000000000000000000';
let myAddress = 'me@example.com';
let myTeams: (typeof DESIGN_TEAM)[] = [];
const createdRooms: unknown[] = [];
const createRoom = mock(async (room: unknown) => {
    createdRooms.push(room);
    return drivePath({ name: 'Ada & Me.eigenchat', mimeType: 'application/eigenchat' });
});
// One object, so the effects that depend on it settle.
const createRoomMutation = { mutateAsync: createRoom, isPending: false };
// The chats the user has with whoever is picked, and the members each look for them asked about.
let existingChats: ChatMatch[] = [];
const lookups: string[][] = [];
afterEach(() => {
    existingChats = [];
    myAddress = 'me@example.com';
    myTeams = [];
    rootLoaded = false;
});

// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: { id: ME_ID, name: 'Me', email: myAddress } }),
    useIsGuest: () => false,
}));
const realChat = { ...(await import('@workspace/lib/chat')) };
mock.module('@workspace/lib/chat', () => ({
    ...realChat,
    useChatSections: () => ({ teams: [], isLoading: false }),
    useCreateChatRoom: () => createRoomMutation,
    // A query with nobody to look for is disabled, which TanStack calls pending for as long as it is.
    useFindChatByMembers: (_ownerId: string, members: string[]) => {
        lookups.push(members);
        return members.length > 0 ? { data: existingChats, isPending: false } : { data: undefined, isPending: true };
    },
}));
const grace: Contact = {
    id: 'grace',
    etag: '',
    firstName: 'Grace',
    lastName: 'Hopper',
    email: ['Grace@example.com'],
    phone: [],
};
const nameless: Contact = { id: 'n', etag: '', firstName: '', lastName: '', email: ['linus@example.com'], phone: [] };
const homeless: Contact = { ...nameless, id: 'h', firstName: 'Turing', email: ['turing at home'] };
const realContacts = { ...(await import('@workspace/lib/contacts')) };
mock.module('@workspace/lib/contacts', () => ({
    ...realContacts,
    useContacts: () => ({ data: [grace, nameless, homeless] }),
}));
const realHome = { ...(await import('@workspace/lib/home')) };
mock.module('@workspace/lib/home', () => ({ ...realHome, useMyTeams: () => ({ data: myTeams }) }));
// The root of the viewer's drive, once it has loaded. The browser's other reads fail and draw an empty browser.
const driveRoot = drivePath({ id: 'root', name: 'Drive', mimeType: DRIVE_MIME_FOLDER, type: 'folder', ownerId: ME_ID });
let rootLoaded = false;
const realDrive = { ...(await import('@workspace/lib/drive')) };
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useRootFolder: (ownerId: string) => ({ data: rootLoaded && ownerId ? driveRoot : undefined }),
}));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/chat', () => realChat);
    mock.module('@workspace/lib/contacts', () => realContacts);
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('@workspace/lib/home', () => realHome);
});

const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { act, createElement, useState } = await import('react');
const { expectFormContract, type } = await import('../../form-contract');
const { ChatCreateWizard } = await import('../../../components/chat/chat-create-wizard');
const { clickRow } = await import('../../menu-rows');
const { pressEnter } = await import('../../press-enter');
const { pressKey } = await import('../../press-key');
const { expectKeyboardReveal } = await import('../../hover-reveal');

// The wizard as a host keeps it: open until it closes itself.
function HostedWizard() {
    const [open, setOpen] = useState(true);
    return createElement(ChatCreateWizard, { open, onOpenChange: setOpen, onNavigate: () => {} });
}

async function openWizard(teams: (typeof DESIGN_TEAM)[] = []) {
    myTeams = teams;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await renderInDocument(
        createElement(
            QueryClientProvider,
            { client },
            createElement(ChatCreateWizard, { open: true, onOpenChange: () => {}, onNavigate: () => {} }),
        ),
    );
}

// Types a person into the people field and presses its + button, as a user picks someone.
async function pick(email: string) {
    await type('People', email);
    const add = document.querySelector<HTMLButtonElement>('button[aria-label="Add"]');
    if (!add) throw new Error('the wizard drew no + button');
    await act(async () => add.click());
}

// The first step waits for its debounced look for an existing chat with these people.
const lookUp = () => act(async () => new Promise((resolve) => setTimeout(resolve, 350)));

const buttonNamed = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);

test('each picked person has a remove button named after them, and it removes only them', async () => {
    await openWizard();
    await pick('ada@example.com');
    await pick('grace@example.com');

    const removeAda = buttonNamed('Remove ada@example.com');
    expect(removeAda).not.toBeNull();
    expect(buttonNamed('Remove grace@example.com')).not.toBeNull();
    expect(buttonNamed('Remove')).toBeNull();

    await act(async () => removeAda?.click());
    expect(buttonNamed('Remove ada@example.com')).toBeNull();
    expect(buttonNamed('Remove grace@example.com')).not.toBeNull();
});

test("a picked person's × shows on hover only for a mouse, and Tab reaches and shows it", async () => {
    await openWizard();
    await pick('ada@example.com');
    const removeAda = buttonNamed('Remove ada@example.com');
    if (!removeAda) throw new Error('the wizard drew no remove button');
    expectKeyboardReveal(removeAda);
});

const pictureBeside = (words: string) =>
    [...document.querySelectorAll('[data-slot="avatar"]')].some(
        (picture) => picture.parentElement?.textContent === words,
    );

test('a picked team shows its picture and has a remove button named after the team, and it goes back to picking people', async () => {
    await openWizard([DESIGN_TEAM]);
    const teamChat = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Team chat');
    if (!teamChat) throw new Error('the wizard drew no Team chat button');
    await act(async () => {
        teamChat.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await clickRow('Design');

    expect(buttonNamed('Remove Design')).not.toBeNull();
    expect(buttonNamed('Remove')).toBeNull();
    expect(pictureBeside('Everyone in Design is a member')).toBe(true);

    // Back leaves the focus off the ×, or the next Enter would remove the team.
    await act(async () => button('Next').click());
    expect(pictureBeside('Design team drive › chats')).toBe(true);
    await act(async () => button('Back').click());
    expect(buttonNamed('Remove Design')).not.toBeNull();
    expect(document.activeElement?.getAttribute('aria-label')).not.toBe('Remove Design');

    await act(async () => buttonNamed('Remove Design')?.click());
    expect(focusedId()).toBe('chat-wizard-people');
    expect(buttonNamed('Remove Design')).toBeNull();
    expect(document.querySelector('#chat-wizard-people')).not.toBeNull();
});

const button = (label: string) => {
    const found = [...document.querySelectorAll('button')].find((b) => b.lastChild?.textContent?.trim() === label);
    if (!found) throw new Error(`the wizard drew no ${label} button`);
    return found;
};
const create = () => button('Create');

async function goToSecondStep(...emails: string[]) {
    for (const email of emails.length ? emails : ['ada@example.com']) await pick(email);
    await lookUp();
    await act(async () => button('Next').click());
}

async function openSecondStep(...emails: string[]) {
    await openWizard();
    await goToSecondStep(...emails);
}

test('the second step keeps the dialog contract', async () => {
    await expectFormContract({
        kind: 'dialog',
        render: () => createElement(HostedWizard),
        submitLabel: 'Create',
        firstField: 'Name',
        onSubmit: createRoom,
        makeChanged: () => goToSecondStep(),
        makeInvalid: async () => {
            await goToSecondStep();
            await type('Name', ' ');
        },
        invalidField: 'Name',
        except: { focus: 'the dialog opens on the people field of step 1; the test below pins both steps' },
    });
    // Each probe waits out step 1's look for an existing chat.
}, 30_000);

test('the wizard opens on the people field, and its second step on the name, selected', async () => {
    await openWizard();
    expect(document.activeElement?.id).toBe('chat-wizard-people');
    await goToSecondStep('ada@example.com');
    const name = document.querySelector<HTMLInputElement>('#chat-wizard-name');
    expect(document.activeElement?.id).toBe('chat-wizard-name');
    expect([name?.selectionStart, name?.selectionEnd]).toEqual([0, name?.value.length]);
});

test('a person typed but not added counts as a change, and Next adds them before it goes on', async () => {
    await renderInDocument(createElement(HostedWizard));
    await type('People', 'ada@example.com');
    await act(async () => {
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.body.textContent).toContain('Discard changes?');
    await act(async () => button('Keep editing').click());

    button('Next').focus();
    await act(async () => button('Next').click());
    expect(buttonNamed('Remove ada@example.com')).not.toBeNull();
    expect(document.querySelector('#chat-wizard-name')).toBeNull();
    // While it looks for an existing chat Next spins and keeps the focus, which a disabled button would drop.
    expect(button('Next').getAttribute('aria-busy')).toBe('true');
    expect(button('Next').disabled).toBe(false);
    await act(async () => button('Next').click());
    expect(document.querySelector('#chat-wizard-name')).toBeNull();
    expect(document.activeElement === button('Next')).toBe(true);
    await lookUp();
    await act(async () => button('Next').click());
    expect(document.querySelector('#chat-wizard-name')).not.toBeNull();
});

test('your own address is refused with the reason, and the text stays', async () => {
    await openWizard();
    await pick('me@example.com');
    const people = document.querySelector<HTMLInputElement>('#chat-wizard-people');
    expect(people?.value).toBe('me@example.com');
    expect(people?.getAttribute('aria-invalid')).toBe('true');
    expect(document.body.textContent).toContain('You are already in the chat');
});

test('the Location bar is a button named for what it does, and Enter on it opens the folder browser', async () => {
    await openSecondStep();

    const change = buttonNamed('Change location');
    if (!change) throw new Error('the Location bar is no button');
    expect(change.getAttribute('aria-expanded')).toBe('false');
    await act(async () => pressKey(change, 'Enter'));
    expect(document.querySelector('button[aria-label="Change location"][aria-expanded="true"]')).not.toBeNull();
});

test('a chat whose location was never opened names no folder, so the server picks the chats folder', async () => {
    createdRooms.length = 0;
    await openSecondStep();
    await act(async () => create().click());
    expect(createdRooms).toEqual([expect.objectContaining({ parentId: undefined, members: ['ada@example.com'] })]);
});

test('once the location is opened, the chat waits for the drive’s root and goes into the folder shown', async () => {
    createdRooms.length = 0;
    rootLoaded = false;
    await openSecondStep();
    await act(async () => buttonNamed('Change location')?.click());
    expect(create().disabled).toBe(true);
    await act(async () => create().click());
    expect(createdRooms).toEqual([]);

    rootLoaded = true;
    // Closing the browser draws the wizard again, as the root's arrival does.
    await act(async () => buttonNamed('Change location')?.click());
    expect(create().disabled).toBe(false);
    await act(async () => create().click());
    expect(createdRooms).toEqual([expect.objectContaining({ parentId: 'root', members: ['ada@example.com'] })]);
});

test("a typed contact's address names the chat by the contact, and an unknown one by its local part", async () => {
    await openSecondStep('ada@example.com', 'grace@example.com');
    expect(document.querySelector<HTMLInputElement>('#chat-wizard-name')?.value).toBe('ada & Grace Hopper');
});

test('the wizard starts clean each time it opens, with the people its caller names', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let show = (_people: { email: string; name: string }[] | null) => {};
    function Host() {
        const [people, setPeople] = useState<{ email: string; name: string }[] | null>(null);
        show = setPeople;
        return createElement(ChatCreateWizard, {
            open: people !== null,
            onOpenChange: () => setPeople(null),
            initialPeople: people ?? [],
        });
    }
    await renderInDocument(createElement(QueryClientProvider, { client }, createElement(Host)));

    await act(async () => show([{ email: 'ada@example.com', name: 'Ada' }]));
    await lookUp();
    await act(async () => button('Next').click());
    await type('Name', 'Plans');
    await act(async () => button('Cancel').click());
    expect(document.querySelector('#chat-wizard-name')).toBeNull();

    await act(async () => show([{ email: 'grace@example.com', name: 'Grace' }]));
    expect(buttonNamed('Remove ada@example.com')).toBeNull();
    expect(buttonNamed('Remove grace@example.com')).not.toBeNull();
    await lookUp();
    await act(async () => button('Next').click());
    expect(document.querySelector<HTMLInputElement>('#chat-wizard-name')?.value).toBe('Grace & Me');
});

test('a name another chat has is said under the name, which keeps the focus and the dialog', async () => {
    const { AppError } = await import('@workspace/lib/api-error');
    await openSecondStep();
    await type('Name', 'Plans');
    createRoom.mockImplementationOnce(async () => {
        throw new AppError({ error: { status: 409, value: 'Taken' }, status: 409 });
    });
    await act(async () => create().click());
    const name = document.querySelector('#chat-wizard-name');
    expect(name?.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement?.id).toBe('chat-wizard-name');
    expect(document.body.textContent).toContain('A chat named "Plans" already exists here.');
    await type('Name', 'Plans 2');
    expect(name?.getAttribute('aria-invalid')).toBeNull();
});

type InitialPeople = { email: string; name: string }[];
const ADA = { email: 'ada@example.com', name: 'Ada' };
const GRACE = { email: 'grace@example.com', name: 'Grace' };

// The wizard as Contacts keeps it: Start chat opens it with people, or changes the people of an open one.
async function renderStartChat() {
    const host = { openWith: (_people: InitialPeople) => {} };
    function Host() {
        const [open, setOpen] = useState(false);
        const [people, setPeople] = useState<InitialPeople>([]);
        host.openWith = (next) => {
            setPeople(next);
            setOpen(true);
        };
        return createElement(ChatCreateWizard, { open, onOpenChange: setOpen, initialPeople: people });
    }
    await renderInDocument(createElement(Host));
    return { openWith: (people: InitialPeople) => act(async () => host.openWith(people)) };
}

const pickedPeople = () =>
    [...document.querySelectorAll('button[aria-label^="Remove "]')].map((b) =>
        b.getAttribute('aria-label')?.replace('Remove ', ''),
    );
const focusedId = () => document.activeElement?.id;

test('new people for an open dialog replace the ones it lists', async () => {
    const { openWith } = await renderStartChat();
    await openWith([GRACE]);
    await openWith([ADA]);
    expect(pickedPeople()).toEqual(['ada@example.com']);
    expect(focusedId()).toBe('chat-wizard-people');
});

test('an opening while the last one fades out starts clean, and the fade keeps what it showed', async () => {
    const release = holdClosingDialogs();
    try {
        const { openWith } = await renderStartChat();
        await openWith([GRACE]);
        await act(async () => button('Cancel').click());
        expect(closingDialog()).not.toBeNull();
        expect(pickedPeople()).toEqual(['grace@example.com']);
        await openWith([ADA]);
        expect(pickedPeople()).toEqual(['ada@example.com']);
        expect(focusedId()).toBe('chat-wizard-people');
    } finally {
        release();
    }
});

test('the same opening again while the last one fades out brings no typed text back', async () => {
    const release = holdClosingDialogs();
    try {
        const { openWith } = await renderStartChat();
        await openWith([]);
        await type('People', 'ada@');
        await act(async () => button('Cancel').click());
        expect(document.querySelector<HTMLInputElement>('#chat-wizard-people')?.value).toBe('ada@');
        await openWith([]);
        expect(document.querySelector<HTMLInputElement>('#chat-wizard-people')?.value).toBe('');
    } finally {
        release();
    }
});

test('once the last person is removed no chat is offered and Next waits for a person', async () => {
    existingChats = [
        { path: drivePath({ name: 'Plans.eigenchat', mimeType: 'application/eigenchat' }), canWrite: true },
    ];
    await openWizard();
    await pick('ada@example.com');
    await lookUp();
    expect(document.body.textContent).toContain('You already have a chat with these people');
    await act(async () => buttonNamed('Remove ada@example.com')?.click());
    expect(document.body.textContent).not.toContain('You already have a chat with these people');
    expect(button('Next').disabled).toBe(true);
    await type('People', 'ada@example.com');
    expect(button('Next').disabled).toBe(false);
});

const pressModEnter = (target: Element) =>
    act(async () => {
        target.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }),
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
    });

test('Cmd+Enter and Enter in the empty people field each go on to the second step, and create nothing', async () => {
    for (const press of [pressModEnter, (target: Element) => act(async () => pressEnter(target))]) {
        createdRooms.length = 0;
        await openWizard();
        await pick('ada@example.com');
        await lookUp();
        const people = document.querySelector('#chat-wizard-people');
        if (!people) throw new Error('the wizard drew no people field');
        await press(people);
        expect(document.querySelector('#chat-wizard-name')).not.toBeNull();
        expect(createdRooms).toEqual([]);
        await unmountAllRoots();
    }
});

test('a name made from many people is cut to what a file name takes, and one that fits stays whole', async () => {
    const nameOf = () => document.querySelector<HTMLInputElement>('#chat-wizard-name')?.value ?? '';
    const { openWith } = await renderStartChat();
    const people = (count: number) =>
        Array.from({ length: count }, (_, i) => ({ email: `p${i}@example.com`, name: `Zoë Person ${i + 10}` }));
    await openWith(people(5));
    await lookUp();
    await act(async () => button('Next').click());
    expect(nameOf()).toBe('Zoë Person 10, Zoë Person 11, Zoë Person 12, Zoë Person 13 & Zoë Person 14');

    await openWith(people(40));
    await lookUp();
    await act(async () => button('Next').click());
    expect(nameOf()).toStartWith('Zoë Person 10, Zoë Person 11, ');
    const bytes = new TextEncoder().encode(`${nameOf()}.eigenchat`).length;
    expect(bytes).toBeLessThanOrEqual(255);
    expect(bytes).toBeGreaterThan(250);
});

test('two contacts with one address are one person, by the first name', async () => {
    const { openWith } = await renderStartChat();
    await openWith([ADA, { email: 'Ada@Example.com', name: 'A. Lovelace' }, GRACE]);
    expect(pickedPeople()).toEqual(['ada@example.com', 'grace@example.com']);
    await lookUp();
    await act(async () => button('Next').click());
    expect(document.querySelector<HTMLInputElement>('#chat-wizard-name')?.value).toBe('Ada & Grace');
});

test('two spellings of one address are one person, shown as people read it, and your own in another is dropped', async () => {
    myAddress = 'me@xn--mnchen-3ya.de';
    const { openWith } = await renderStartChat();
    await openWith([
        { email: 'Zoe@xn--mnchen-3ya.de', name: '' },
        { email: 'zoe@münchen.de', name: 'Zoe' },
        { email: 'me@münchen.de', name: 'Me' },
    ]);
    expect(pickedPeople()).toEqual(['zoe@münchen.de']);
    await lookUp();
    await act(async () => button('Next').click());
    expect(document.querySelector<HTMLInputElement>('#chat-wizard-name')?.value).toBe('zoe@münchen.de & Me');
});

test('your own address typed in another spelling is refused with the reason', async () => {
    myAddress = 'me@xn--mnchen-3ya.de';
    await openWizard();
    await pick('me@münchen.de');
    expect(document.body.textContent).toContain('You are already in the chat');
});

test('a taken name loses its reason once the chat goes to another folder', async () => {
    const { AppError } = await import('@workspace/lib/api-error');
    rootLoaded = true;
    await openSecondStep();
    await type('Name', 'Plans');
    createRoom.mockImplementationOnce(async () => {
        throw new AppError({ error: { status: 409, value: 'Taken' }, status: 409 });
    });
    await act(async () => create().click());
    const name = document.querySelector('#chat-wizard-name');
    expect(name?.getAttribute('aria-invalid')).toBe('true');
    await act(async () => buttonNamed('Change location')?.click());
    expect(name?.getAttribute('aria-invalid')).toBeNull();
});

test('the focus goes to the people field after Back and after a remove, and to the name after Change', async () => {
    await openSecondStep('ada@example.com', 'grace@example.com');
    const change = buttonNamed('Change location');
    await act(async () => {
        change?.focus();
        change?.click();
    });
    expect(focusedId()).toBe('chat-wizard-name');
    const folders = document.querySelector<HTMLButtonElement>('button[aria-expanded="true"]');
    await act(async () => {
        folders?.focus();
        folders?.click();
    });
    expect(folders).not.toBeNull();
    expect(focusedId()).toBe('chat-wizard-name');
    await act(async () => button('Back').click());
    expect(focusedId()).toBe('chat-wizard-people');
    const remove = buttonNamed('Remove ada@example.com');
    await act(async () => {
        remove?.focus();
        remove?.click();
    });
    expect(focusedId()).toBe('chat-wizard-people');
});

test('Cmd+Enter while the drive’s root still loads creates nothing', async () => {
    createdRooms.length = 0;
    await openSecondStep();
    await act(async () => buttonNamed('Change location')?.click());
    const name = document.querySelector('#chat-wizard-name');
    if (!name) throw new Error('the wizard drew no name field');
    await pressModEnter(name);
    expect(createdRooms).toEqual([]);
});

test('a picked member is looked up and added by reference', async () => {
    createdRooms.length = 0;
    lookups.length = 0;
    await openWizard([DESIGN_TEAM]);
    await type('People', 'bob');
    const people = document.querySelector('#chat-wizard-people');
    if (!people) throw new Error('the wizard drew no people field');
    await act(async () => pressEnter(people));
    expect(pickedPeople()).toEqual(['bob@test.eigen.is']);
    await lookUp();
    expect(lookups.at(-1)).toEqual([DESIGN_TEAM.members[0].ref]);
    await act(async () => button('Next').click());
    await act(async () => create().click());
    expect(createdRooms).toEqual([
        expect.objectContaining({ fileName: 'Bob & Me', members: [DESIGN_TEAM.members[0].ref] }),
    ]);
});

test('a picked contact with no name names the chat by the local part of the address', async () => {
    await openWizard();
    await type('People', 'linus');
    const people = document.querySelector('#chat-wizard-people');
    if (!people) throw new Error('the wizard drew no people field');
    await act(async () => pressEnter(people));
    await lookUp();
    await act(async () => button('Next').click());
    expect(document.querySelector<HTMLInputElement>('#chat-wizard-name')?.value).toBe('linus & Me');
});

test('a picked contact whose address is no address is refused with the reason', async () => {
    await openWizard();
    await type('People', 'turing');
    const people = document.querySelector('#chat-wizard-people');
    if (!people) throw new Error('the wizard drew no people field');
    await act(async () => pressEnter(people));
    expect(pickedPeople()).toEqual([]);
    expect(people.getAttribute('aria-invalid')).toBe('true');
});

test('an opened location is no change, so Esc closes without asking', async () => {
    const { openWith } = await renderStartChat();
    await openWith([ADA]);
    await lookUp();
    await act(async () => button('Next').click());
    await act(async () => buttonNamed('Change location')?.click());
    await act(async () => {
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.body.textContent).not.toContain('Discard changes?');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test('a click on an existing chat’s Open opens it once', async () => {
    const plans = drivePath({ name: 'Plans.eigenchat', mimeType: 'application/eigenchat' });
    existingChats = [{ path: plans, canWrite: false }];
    const onNavigate = mock((_path: typeof plans) => {});
    await renderInDocument(
        createElement(ChatCreateWizard, { open: true, onOpenChange: () => {}, initialPeople: [ADA], onNavigate }),
    );
    await lookUp();
    expect(document.body.textContent).toContain('2 members · view only');
    const open = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Open' && b.type === 'button');
    await act(async () => open?.click());
    expect(onNavigate.mock.calls).toEqual([[plans]]);
});
