import { afterAll, afterEach, beforeEach, expect, mock, setSystemTime, spyOn, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import { teamOwnerId } from '@workspace/lib/types';
import type { ContactSuggestion } from '@workspace/lib/types/contact';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_MIME_DOC, DRIVE_MIME_FOLDER } from '@workspace/lib/types/drive';
import type {
    DirectAccessItem,
    DriveACL,
    DriveVisibility,
    EffectiveMember,
    InheritedAccessItem,
} from '@workspace/lib/types/drive-access';
import type { Reference } from '@workspace/lib/types/owner';
import type { MyTeam } from '@workspace/lib/types/settings';
import { PERSON_REFUSALS } from '@workspace/lib/validation';
import { drivePath } from '../../drive-path';
import { expectFormContract, field, type } from '../../form-contract';
import { installHappyDom } from '../../happy-dom';
import { nextTask, pointerClick } from '../../pointer-press';
import { pressEnter } from '../../press-enter';
import { pressKey } from '../../press-key';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

// The people and contacts the rows look up, and the folders above the item, which a test sets.
let breadcrumb: DrivePath[] = [];
let breadcrumbAnswered: Promise<void> | undefined;
let breadcrumbStatus = 200;
const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
        async (input: RequestInfo | URL) => {
            const url = input instanceof Request ? input.url : String(input);
            if (!url.includes('/breadcrumb')) return Response.json([]);
            await breadcrumbAnswered;
            return Response.json(breadcrumb, { status: breadcrumbStatus });
        },
        { preconnect: fetch.preconnect },
    ),
);

// The signed-in member, who owns what drivePath makes unless a test names another owner.
const ME = testRef('Owner0123456789abcdefABCDEFghijk');
const MY_EMAIL = 'owner@example.com';
let myEmail = MY_EMAIL;
// A member, and a former member the server still knows the name of.
const MARK = testRef('Mark0123456789abcdefABCDEFghijkl');
const ANNA = testRef('Anna0123456789abcdefABCDEFghijkl');
const OWNER: DirectAccessItem = { id: ME, read: true, write: true, owner: true };
const MARK_EDITOR: DirectAccessItem = { id: MARK, read: true, write: true, owner: false };
const ANNA_VIEWER: DirectAccessItem = { id: ANNA, read: true, write: false, owner: false };
const ADA: DirectAccessItem = { id: testRef('ada@example.com'), read: true, write: true, owner: false };
const BOB: DirectAccessItem = { id: testRef('bob@example.com'), read: true, write: false, owner: false };
const ERIN: DirectAccessItem = { id: testRef('erin@example.com'), read: true, write: false, owner: false };
const CAROL: InheritedAccessItem = {
    id: testRef('carol@example.com'),
    read: true,
    write: false,
    sourceFolderName: 'Projects',
};
// Who the lookup says each reference is; an address shows as itself.
const PEOPLE: Record<string, string> = {
    [ME]: 'Olivia Owner',
    [MARK]: 'Mark de Vries',
    [ANNA]: 'Anna Jansen (deleted)',
};
// Today's address of each member, as the lookup gives it.
const ADDRESSES: Record<string, string> = {
    [ME]: MY_EMAIL,
    [MARK]: 'mark@test.eigen.is',
    [testRef('jan@other.org')]: 'jan@other.org',
};
const team = (id: string): MyTeam => ({
    id,
    name: 'Design',
    members: [],
    mounts: [],
    calendars: [],
    mailAddress: null,
    mailAliases: [],
});
const NO_ACCOUNT = `new@test.eigen.is ${PERSON_REFUSALS.noAccountYet}`;

// What the Drive hooks answer, which a test changes before it opens the dialog.
let directList: DirectAccessItem[] = [];
let inheritedList: InheritedAccessItem[] = [];
let isGuest = false;
let isEffectiveOwner = true;
let myTeams: MyTeam[] = [];
// Who the server says can reach the item, by reference.
let effectiveMembers: EffectiveMember[] = [];
let publicLinks = true;
let suggestions: ContactSuggestion[] = [];
// People whose lookup has not answered yet.
let unanswered: readonly Reference[] = [];
// What the dialog last asked the suggestions to leave out.
let excludedFromSuggestions: readonly string[] = [];

const updateACL = mock(async (_variables: unknown) => {});
// Copies, because mock.module rewrites a loaded module's exports in place, and afterAll puts the originals back.
const realDrive = { ...(await import('@workspace/lib/drive')) };
const realAuth = { ...(await import('@workspace/lib/auth')) };
const realHome = { ...(await import('@workspace/lib/home')) };
const realContacts = { ...(await import('@workspace/lib/contacts')) };
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useUpdateACL: () => ({ mutateAsync: updateACL }),
    useIsEffectiveOwner: () => isEffectiveOwner,
    useEffectiveMembers: () => ({ data: effectiveMembers }),
    useDriveAccess: (path: DrivePath) => {
        // A second item, which Erin can see and nobody else.
        const direct = path.id === plans.id ? [OWNER, ERIN] : directList;
        return {
            // The General access of the item and its folders, as the hook reads it from the breadcrumb.
            ...realDrive.useDriveAccess(path),
            directList: direct,
            inheritedList,
            allEntries: [...direct, ...inheritedList],
        };
    },
}));
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => ({ user: { id: ME, email: myEmail } }),
    useIsGuest: () => isGuest,
}));
mock.module('@workspace/lib/home', () => ({ ...realHome, useMyTeams: () => ({ data: myTeams }) }));
mock.module('@workspace/lib/contacts', () => ({
    ...realContacts,
    useContactSuggestions: (_query: string, _onlyInternalMails?: boolean, excludeIds: readonly string[] = []) => {
        excludedFromSuggestions = excludeIds;
        return { suggestions, isLoading: false };
    },
}));
mock.module('@workspace/lib/public', () => ({
    ...realPublic,
    usePublicConfig: () => ({ data: { publicLinks } }),
    usePerson: (ref?: Reference) => ({
        kind: undefined,
        displayName: PEOPLE[ref ?? ''] ?? ref ?? '',
        resolvedEmail: '',
        avatarSrc: '',
        isLoading: false,
    }),
    usePeople: (refs: readonly Reference[]) =>
        Object.fromEntries(
            refs
                .filter((ref) => !unanswered.includes(ref))
                .map((ref) => [
                    ref,
                    {
                        kind: 'member',
                        displayName: PEOPLE[ref] ?? ref,
                        resolvedEmail: ADDRESSES[ref] ?? '',
                        avatarSrc: '',
                    },
                ]),
        ),
}));
afterAll(() => {
    fetchSpy.mockRestore();
    mock.module('@workspace/lib/drive', () => realDrive);
    mock.module('@workspace/lib/auth', () => realAuth);
    mock.module('@workspace/lib/home', () => realHome);
    mock.module('@workspace/lib/contacts', () => realContacts);
    mock.module('@workspace/lib/public', () => realPublic);
});

const { act, createElement, useState } = await import('react');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { AppError, onMutationError } = await import('@workspace/lib/api-error');
const { DriveAccessDialog } = await import('../../../components/drive/drive-access-dialog');

const notes = drivePath({ id: 'notes', name: 'Notes.eigendoc', mimeType: DRIVE_MIME_DOC, ownerId: ME });
// Notes in someone else's drive, where the signed-in user holds the given entry, or none.
const sharedNotes = (entry?: DriveACL): DrivePath => ({
    ...notes,
    ownerId: 'someone-else',
    acl: entry ? [entry] : null,
});
const MY_EDITOR_ENTRY = { id: ME, read: true, write: true };
const plans = drivePath({ id: 'plans', name: 'Plans.eigendoc', mimeType: DRIVE_MIME_DOC, ownerId: ME });
const onOpenChange = mock((_open: boolean) => {});
let unmount = async () => {};
afterEach(() => unmount());
afterEach(() => setSystemTime());
beforeEach(() => {
    updateACL.mockReset();
    updateACL.mockImplementation(async () => {});
    onOpenChange.mockClear();
    directList = [OWNER, ADA, BOB];
    inheritedList = [CAROL];
    isGuest = false;
    isEffectiveOwner = true;
    breadcrumb = [];
    breadcrumbAnswered = undefined;
    breadcrumbStatus = 200;
    sharedPath = notes;
    myTeams = [];
    effectiveMembers = [];
    publicLinks = true;
    suggestions = [];
    unanswered = [];
    myEmail = MY_EMAIL;
    requester = undefined;
});

// The dialog under a parent that owns `open`, as Drive's item menu does, or an access request's link.
let sharedPath = notes;
let requester: Reference | undefined;
function Harness() {
    const [open, setOpen] = useState(true);
    return createElement(DriveAccessDialog, {
        path: sharedPath,
        requester,
        open,
        onOpenChange: (next: boolean) => {
            onOpenChange(next);
            setOpen(next);
        },
    });
}

async function open() {
    ({ unmount } = await renderInDocument(createElement(Harness)));
    await nextTask();
}

// The dialog as Drive's folder page hosts it: the page takes the item out of its URL when Share closes, so the path
// goes back to null.
function PageHarness() {
    const [path, setPath] = useState<DrivePath | null>(notes);
    return createElement(DriveAccessDialog, {
        path,
        open: path !== null,
        onOpenChange: (next: boolean) => {
            onOpenChange(next);
            if (!next) setPath(null);
        },
    });
}

// The dialog as an editor route hosts it: Back or Forward swaps the item while Share stays open.
let showPath = (_path: DrivePath) => {};
function RouteHarness() {
    const [path, setPath] = useState(sharedPath);
    const [open, setOpen] = useState(true);
    showPath = setPath;
    return createElement(DriveAccessDialog, {
        path,
        open,
        onOpenChange: (next: boolean) => {
            onOpenChange(next);
            setOpen(next);
        },
    });
}

async function openOnRoute() {
    ({ unmount } = await renderInDocument(createElement(RouteHarness)));
    await nextTask();
}

// Another sharer's save reaches the open dialog: who their save left in the list, and what it changed on the item.
async function savedElsewhere({ list = directList, ...change }: Partial<DrivePath> & { list?: DirectAccessItem[] }) {
    directList = list;
    sharedPath = { ...sharedPath, ...change };
    await act(async () => showPath(sharedPath));
}

const dialog = () => document.querySelector('[role="dialog"]');
// The footer's buttons, apart from the corner X, which a screen reader calls Close too.
const footerButtons = () => [
    ...(dialog()?.querySelectorAll<HTMLButtonElement>('[data-slot="dialog-footer"] button') ?? []),
];
// A pending button's spinner comes before its label.
const button = (label: string) => footerButtons().find((b) => b.lastChild?.textContent === label);
// happy-dom doesn't disable a button inside a disabled fieldset, which a browser does.
const isDisabled = (target: HTMLButtonElement | undefined) =>
    !!target && (target.disabled || target.closest('fieldset')?.disabled === true);
const contactField = () => {
    const input = dialog()?.querySelector<HTMLInputElement>('input[placeholder="Add people by name or email…"]');
    if (!input) throw new Error('the dialog has no contact field');
    return input;
};
const pressEsc = () =>
    act(async () => {
        contactField().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
// The envelope waits for Save while something is changed, and says so.
const isChanged = () => !!dialog()?.querySelector('button[aria-label="Save changes first"]');
const fieldError = () => dialog()?.querySelector('[data-slot="field-error"]')?.textContent;
const addByEnter = async (email: string) => {
    await type('Add people', email);
    await act(async () => pressEnter(contactField()));
    await nextTask();
};

// Each person's row: their name, and the access shown beside it, in a picker or as text.
const rows = () =>
    [...(dialog()?.querySelectorAll('[data-slot="avatar"]') ?? [])].map((a) => a.parentElement?.parentElement);
const people = () =>
    rows().map((row) => {
        const access = row?.querySelector('[data-slot="select-trigger"]') ?? row?.children[1];
        return `${row?.querySelector('p')?.textContent}: ${access?.textContent}`;
    });

const RESTRICTED = 'Restricted';
const SIGNED_IN = 'Anyone signed in with the link';
const ANYONE = 'Anyone with the link';
const PUBLIC_LINK_NOTE = 'Anyone on the internet with the link can view';

// Every picker in the dialog: each person's role, General access and the role a signed-in link gives.
const triggers = () => [...(dialog()?.querySelectorAll('[data-slot="select-trigger"]') ?? [])];
// The General access picker, what it shows, and the choices its open list offers, which Radix portals to the body.
const generalAccess = () => field('General access');
const options = () => [...document.querySelectorAll('[data-slot="select-content"] [role="option"]')];
// Picking what is shown already closes the list and changes nothing.
async function generalAccessChoices(shown = generalAccess().textContent) {
    await pointerClick(generalAccess());
    const offered = options();
    await pointerClick(offered.find((option) => option.textContent === shown));
    return offered.map((option) => option.textContent);
}
async function chooseGeneralAccess(label: string) {
    await pointerClick(generalAccess());
    await pointerClick(options().find((option) => option.textContent === label));
}

// What a signed-in link lets people do.
async function chooseRole(label: string) {
    await pointerClick(field('Link permission'));
    await pointerClick(options().find((option) => option.textContent === label));
}

async function chooseAccess(email: string, label: string) {
    const row = rows().find((r) => r?.querySelector('p')?.textContent === email);
    await pointerClick(row?.querySelector('[data-slot="select-trigger"]'));
    // Radix portals the open list to the body.
    await pointerClick(
        [...document.querySelectorAll('[data-slot="select-content"] [role="option"]')].find(
            (option) => option.textContent?.trim() === label,
        ),
    );
}

test('Share keeps the dialog contract', async () => {
    await expectFormContract({
        kind: 'dialog',
        render: () => createElement(Harness),
        submitLabel: 'Save',
        firstField: 'Add people',
        onSubmit: updateACL,
        makeChanged: () => chooseGeneralAccess(SIGNED_IN),
        makeInvalid: () => type('Add people', 'not-an-email'),
        invalidField: 'Add people',
        except: { enter: 'Enter in the people field adds the person typed, and never saves' },
    });
});

test('Share lists who has access, and Save with nothing changed closes and sends nothing', async () => {
    await open();
    expect(dialog()?.querySelector('h2')?.textContent).toBe('Share Notes');
    expect(people()).toEqual([
        'Olivia Owner: Owner',
        'ada@example.com: Editor',
        'bob@example.com: Viewer',
        'carol@example.com: Viewer',
    ]);
    // A screen reader hears whose access each select holds.
    expect([field('ada@example.com'), field('bob@example.com')].map((s) => s.textContent)).toEqual([
        'Editor',
        'Viewer',
    ]);
    expect(footerButtons().map((b) => b.textContent)).toEqual(['Cancel', 'Save']);
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL).not.toHaveBeenCalled();
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test('Save adds a person still typed in the field, and saves them with the rest', async () => {
    await open();
    await chooseAccess('bob@example.com', 'Editor');
    await type('Add people', 'dan@example.com');
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [
            expect.objectContaining({
                add: [
                    { id: testRef('bob@example.com'), read: true, write: true },
                    { id: 'dan@example.com', read: true, write: true },
                ],
                remove: [],
            }),
        ],
    ]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test('a typed person alone counts as a change, so Esc asks before it drops them', async () => {
    await open();
    await type('Add people', 'dan@example.com');
    await pressEsc();
    const titles = [...document.querySelectorAll('[role="dialog"] h2')].map((h) => h.textContent);
    expect(titles).toContain('Discard changes?');
    expect(onOpenChange).not.toHaveBeenCalled();
});

test('your own address is refused under the field, listed or not', async () => {
    await open();
    await addByEnter(MY_EMAIL);
    expect(fieldError()).toBe('You already have access');
    directList = [ADA];
    await unmount();
    await open();
    await addByEnter(MY_EMAIL);
    expect(fieldError()).toBe('You already have access');
    expect(people()).not.toContain('Olivia Owner: Editor');
});

// On an international mail domain an account keeps the xn-- form, and people type the letters.
test('your own address typed with the letters of its domain is yours', async () => {
    myEmail = 'owner@xn--mnchen-3ya.de';
    await open();
    await addByEnter('owner@münchen.de');
    expect(fieldError()).toBe('You already have access');
});

test('a person set to Remove is added back with the access they had', async () => {
    await open();
    await chooseAccess('bob@example.com', 'Remove');
    expect(people()).toContain('bob@example.com: Remove');
    await addByEnter('bob@example.com');
    expect(fieldError()).toBeUndefined();
    expect(people()).toContain('bob@example.com: Viewer');
    await chooseAccess('bob@example.com', 'Remove');
    await type('Add people', 'bob@example.com');
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL).not.toHaveBeenCalled();
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

// An editor who set their own entry to Remove can take it back as anyone else's, not be told they have access.
test('your own entry set to Remove is added back by your own address', async () => {
    directList = [{ ...ADA, id: ME }, BOB];
    isEffectiveOwner = false;
    sharedPath = sharedNotes(MY_EDITOR_ENTRY);
    await open();
    await chooseAccess('Olivia Owner', 'Remove');
    expect(people()).toContain('Olivia Owner: Remove');
    await addByEnter(MY_EMAIL);
    expect(fieldError()).toBeUndefined();
    expect(people()).toContain('Olivia Owner: Editor');
});

test('Enter in the contact field adds the person and saves nothing', async () => {
    await open();
    await addByEnter('dan@example.com');
    expect(people()).toContain('dan@example.com: Editor');
    expect(contactField().value).toBe('');

    // An empty field takes Enter too, so a pending change is still not saved.
    await act(async () => pressEnter(contactField()));
    await nextTask();
    expect(updateACL).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
});

test('a former member reads as deleted, and Remove sends her stored id', async () => {
    directList = [OWNER, ANNA_VIEWER];
    await open();
    expect(people()).toContain('Anna Jansen (deleted): Viewer');
    await chooseAccess('Anna Jansen (deleted)', 'Remove');
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([[expect.objectContaining({ add: [], remove: [ANNA] })]]);
});

test("a member's or a former member's new role is sent by the id stored", async () => {
    directList = [OWNER, MARK_EDITOR, ANNA_VIEWER];
    await open();
    await chooseAccess('Mark de Vries', 'Viewer');
    await chooseAccess('Anna Jansen (deleted)', 'Editor');
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [
            expect.objectContaining({
                add: [
                    { id: MARK, read: true, write: false },
                    { id: ANNA, read: true, write: true },
                ],
                remove: [],
            }),
        ],
    ]);
});

test('a team member picked from the suggestions is sent by their reference, never their address', async () => {
    directList = [OWNER];
    const email = 'mark@test.eigen.is';
    suggestions = [{ kind: 'team', id: email, displayName: 'Mark de Vries', email, teamId: 'design', ref: MARK }];
    await open();
    await type('Add people', 'mar');
    await act(async () => {
        dialog()
            ?.querySelector('li')
            ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });
    expect(contactField().value).toBe('');
    expect(people()).toEqual(['Olivia Owner: Owner', 'Mark de Vries: Editor', 'carol@example.com: Viewer']);
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [expect.objectContaining({ add: [{ id: MARK, read: true, write: true }], remove: [] })],
    ]);
    expect(JSON.stringify(updateACL.mock.calls)).not.toContain(email);
});

test.each([
    ['tom@test.eigen.is', 'tom@test.eigen.is'],
    ['tom@xn--mnchen-3ya.de', 'tom@münchen.de'],
])('a teammate at %s, typed as %s, is sent by the reference their team gives', async (email, typed) => {
    const tom = testRef('Tom00123456789abcdefABCDEFghijkl');
    directList = [OWNER];
    myTeams = [{ ...team('design'.padEnd(32, '0')), members: [{ ref: tom, email, name: 'Tom Visser' }] }];
    await open();
    await type('Add people', typed);
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [expect.objectContaining({ add: [{ id: tom, read: true, write: true }], remove: [] })],
    ]);
});

test('a typed address the server has no account for stays in the list, refused under the field', async () => {
    updateACL.mockImplementationOnce(async () => {
        throw new AppError({ status: 400, error: { status: 400, value: NO_ACCOUNT } });
    });
    await open();
    await type('Add people', 'new@test.eigen.is');
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [expect.objectContaining({ add: [{ id: 'new@test.eigen.is', read: true, write: true }] })],
    ]);
    expect(fieldError()).toBe(NO_ACCOUNT);
    expect(contactField().getAttribute('aria-invalid')).toBe('true');
    expect(people()).toContain('new@test.eigen.is: Editor');
    expect(onOpenChange).not.toHaveBeenCalled();
});

test('an access request opens with the requester waiting by name, and a deleted one is refused under the field', async () => {
    requester = ANNA;
    directList = [OWNER];
    updateACL.mockImplementationOnce(async () => {
        throw new AppError({ status: 400, error: { status: 400, value: PERSON_REFUSALS.noAccount } });
    });
    await open();
    expect(people()).toContain('Anna Jansen (deleted): Editor');
    expect(contactField().value).toBe('');
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [expect.objectContaining({ add: [{ id: ANNA, read: true, write: true }], remove: [] })],
    ]);
    expect(fieldError()).toBe(PERSON_REFUSALS.noAccount);
    expect(onOpenChange).not.toHaveBeenCalled();
});

// The list holds Mark by id, so his address, typed or from his contact card, names the entry already there, and the
// suggestions leave his card out.
test("a listed member's address, typed or picked from a personal contact, is refused and sends nothing", async () => {
    const email = 'mark@test.eigen.is';
    directList = [OWNER, MARK_EDITOR];
    effectiveMembers = [{ ref: MARK, read: true, write: true }];
    await open();
    expect(excludedFromSuggestions).toContain(email);
    await addByEnter(email);
    expect(fieldError()).toBe(`${email} is already in the list`);
    await unmount();

    suggestions = [{ kind: 'personal', id: 'card', displayName: 'Mark de Vries', email }];
    await open();
    await type('Add people', 'mar');
    await act(async () => {
        dialog()
            ?.querySelector('li')
            ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });
    expect(fieldError()).toBe(`${email} is already in the list`);
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL).not.toHaveBeenCalled();
    expect(people()).toEqual(['Olivia Owner: Owner', 'Mark de Vries: Editor', 'carol@example.com: Viewer']);
});

test('someone the folder gives access too has one row that says so, whatever is picked for them here', async () => {
    inheritedList = [
        CAROL,
        { ...ADA, write: false, sourceFolderName: 'Archive' },
        { ...BOB, write: true, sourceFolderName: 'Projects' },
    ];
    await open();
    const rowOf = (id: string) => rows().find((row) => row?.textContent?.includes(id))?.textContent;
    const others = ['Olivia Owner: Owner', `${ADA.id}: Editor`];
    expect(people()).toEqual([...others, `${BOB.id}: Viewer`, `${CAROL.id}: Viewer`]);
    expect(rowOf(ADA.id)).toContain('(also Viewer from /Archive)');
    expect(rowOf(BOB.id)).toContain('(also Editor from /Projects)');
    await chooseAccess(BOB.id, 'Remove');
    expect(people()).toEqual([...others, `${BOB.id}: Remove`, `${CAROL.id}: Viewer`]);
    expect(rowOf(BOB.id)).toContain('(also Editor from /Projects)');
});

test('someone with access through the folder alone is suggested, and added to the item itself', async () => {
    await open();
    expect(excludedFromSuggestions).not.toContain(CAROL.id);
    await addByEnter(CAROL.id);
    expect(people()).toEqual(['Olivia Owner: Owner', `${ADA.id}: Editor`, `${BOB.id}: Viewer`, `${CAROL.id}: Editor`]);
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [expect.objectContaining({ add: [{ id: CAROL.id, read: true, write: true }], remove: [] })],
    ]);
});

test('a member set to Remove and typed again by address comes back as their own entry', async () => {
    directList = [OWNER, MARK_EDITOR];
    effectiveMembers = [{ ref: MARK, read: true, write: true }];
    await open();
    await chooseAccess('Mark de Vries', 'Remove');
    await addByEnter('mark@test.eigen.is');
    expect(people()).toEqual(['Olivia Owner: Owner', 'Mark de Vries: Editor', 'carol@example.com: Viewer']);
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL).not.toHaveBeenCalled();
});

test("the owner's address typed by an editor is refused as already in the list", async () => {
    const email = 'mark@test.eigen.is';
    directList = [
        { ...MARK_EDITOR, owner: true },
        { ...ADA, id: ME },
    ];
    effectiveMembers = [{ ref: MARK, read: true, write: true }];
    isEffectiveOwner = false;
    sharedPath = sharedNotes(MY_EDITOR_ENTRY);
    await open();
    await type('Add people', email);
    await pointerClick(button('Save'));
    await nextTask();
    expect(fieldError()).toBe(`${email} is already in the list`);
    expect(updateACL).not.toHaveBeenCalled();
});

test('Copy emails copies the address each person has today, never an id', async () => {
    directList = [OWNER, MARK_EDITOR, ANNA_VIEWER];
    effectiveMembers = [
        { ref: ME, read: true, write: true },
        { ref: MARK, read: true, write: true },
        { ref: testRef('jan@other.org'), read: true, write: false },
    ];
    const written = spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    await open();
    await pointerClick(dialog()?.querySelector('button[aria-label="Copy emails"]'));
    const copied = written.mock.calls;
    written.mockRestore();
    expect(copied).toEqual([[`${MY_EMAIL}, mark@test.eigen.is, jan@other.org`]]);
});

test('Copy emails waits until every person is looked up, so it leaves no one out', async () => {
    directList = [OWNER, MARK_EDITOR];
    effectiveMembers = [
        { ref: ME, read: true, write: true },
        { ref: MARK, read: true, write: true },
    ];
    unanswered = [MARK];
    await open();
    expect(dialog()?.querySelector<HTMLButtonElement>('button[aria-label="Copy emails"]')?.disabled).toBe(true);
});

test('a 400 that names no person is no field error: the hook toasted it and the dialog stays', async () => {
    updateACL.mockImplementationOnce(async () => {
        const failure = new AppError({
            status: 400,
            error: { status: 400, value: 'Cannot change the inside of a document' },
        });
        onMutationError(failure);
        throw failure;
    });
    await open();
    await addByEnter('dan@example.com');
    await pointerClick(button('Save'));
    await nextTask();
    expect(fieldError()).toBeUndefined();
    expect(contactField().getAttribute('aria-invalid')).not.toBe('true');
    expect(onOpenChange).not.toHaveBeenCalled();
});

test('Remove on a team sends its team_ reference', async () => {
    const teamId = 'abcdef0123456789abcdef0123456789';
    const teamRef = testRef(teamOwnerId(teamId));
    directList = [OWNER, { id: teamRef, read: true, write: false, owner: false }];
    await open();
    // A team's name opens a popover, so its row is found by its picker, the first one beside the owner's.
    await pointerClick(triggers()[0]);
    await pointerClick(options().find((option) => option.textContent?.trim() === 'Remove'));
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([[expect.objectContaining({ add: [], remove: [teamRef] })]]);
});

test('a person already in the list stays in the field, refused under it', async () => {
    await open();
    await addByEnter('ada@example.com');
    expect(contactField().value).toBe('ada@example.com');
    expect(contactField().getAttribute('aria-invalid')).toBe('true');
    expect(fieldError()).toBe('ada@example.com is already in the list');
});

const TEAM_ID = 'abcdef0123456789abcdef0123456789';
const TEAM = teamOwnerId(TEAM_ID);
const entry = (id: string, role?: 'editor' | 'viewer'): DirectAccessItem => ({
    id: testRef(id),
    read: role !== undefined,
    write: role === 'editor',
    owner: false,
});
const DAN = entry('dan@example.com', 'editor');

test('what another sharer changes shows in the open dialog, and Save sends only the people edited here', async () => {
    myTeams = [team(TEAM_ID)];
    await openOnRoute();
    await addByEnter(DAN.id);
    await addByEnter(CAROL.id);
    await pointerClick(button('Share with team'));
    await pointerClick(
        [...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent === 'Design'),
    );
    await savedElsewhere({ list: [OWNER, { ...ADA, write: false }] });
    expect(people().filter((row) => !row.startsWith(TEAM))).toEqual([
        'Olivia Owner: Owner',
        `${ADA.id}: Viewer`,
        `${DAN.id}: Editor`,
        `${CAROL.id}: Editor`,
    ]);
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [
            expect.objectContaining({
                add: [DAN.id, CAROL.id, TEAM].map((id) => ({ id, read: true, write: true })),
                remove: [],
            }),
        ],
    ]);
});

test.each([
    { name: 'a guest given another role', person: ADA, picked: 'Viewer' },
    { name: 'a guest set to Remove', person: BOB, picked: 'Remove' },
    { name: 'a team given another role', person: entry(TEAM, 'viewer'), picked: 'Editor' },
])('the edit of $name goes when another sharer removes them, and an own addition stays', async ({ person, picked }) => {
    for (const additions of [[], [DAN]]) {
        updateACL.mockClear();
        directList = [OWNER, person];
        await openOnRoute();
        await pointerClick(triggers()[0]);
        await pointerClick(options().find((option) => option.textContent?.trim() === picked));
        expect(isChanged()).toBe(true);
        await savedElsewhere({ list: [OWNER] });
        expect(people()).toEqual(['Olivia Owner: Owner', `${CAROL.id}: Viewer`]);
        expect(isChanged()).toBe(false);
        for (const { id } of additions) await addByEnter(id);
        await pointerClick(button('Save'));
        await nextTask();
        expect(updateACL.mock.calls).toEqual(
            additions.map(({ id, read, write }) => [
                expect.objectContaining({ add: [{ id, read, write }], remove: [] }),
            ]),
        );
        await unmount();
    }
});

test('a person added here whom another sharer adds as Viewer has one row, and Save sends the role picked here', async () => {
    await openOnRoute();
    await addByEnter(DAN.id);
    await savedElsewhere({ list: [OWNER, entry(DAN.id, 'viewer')] });
    expect(people()).toEqual(['Olivia Owner: Owner', `${DAN.id}: Editor`, `${CAROL.id}: Viewer`]);
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [expect.objectContaining({ add: [{ id: DAN.id, read: true, write: true }], remove: [] })],
    ]);
});

test('a person put back as they were is no change, and follows another sharer again', async () => {
    await openOnRoute();
    await chooseAccess(ADA.id, 'Viewer');
    await chooseAccess(ADA.id, 'Editor');
    await chooseAccess(BOB.id, 'Remove');
    await addByEnter(BOB.id);
    await savedElsewhere({ list: [OWNER, { ...ADA, write: false }, { ...BOB, write: true }] });
    expect(people()).toEqual(['Olivia Owner: Owner', `${ADA.id}: Viewer`, `${BOB.id}: Editor`, `${CAROL.id}: Viewer`]);
    await pressEsc();
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test('a person added and set to Remove again is no change, and keeps what another sharer gives them then', async () => {
    await openOnRoute();
    await addByEnter(DAN.id);
    await chooseAccess(DAN.id, 'Remove');
    expect(people()).toContain(`${DAN.id}: Remove`);
    expect(isChanged()).toBe(false);
    directList = [...directList, entry(DAN.id, 'viewer')];
    await savedElsewhere({});
    await chooseAccess(BOB.id, 'Editor');
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [expect.objectContaining({ add: [{ id: BOB.id, read: true, write: true }], remove: [] })],
    ]);
});

test('an old entry that gives nothing is no change of its own, and goes at the next Save that has one', async () => {
    directList = [OWNER, entry(ERIN.id)];
    await open();
    expect(isChanged()).toBe(false);
    await addByEnter(DAN.id);
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [expect.objectContaining({ add: [{ id: DAN.id, read: true, write: true }], remove: [ERIN.id] })],
    ]);
});

test('Save sends exactly what changed and closes once it is saved', async () => {
    await open();
    await addByEnter('dan@example.com');
    await chooseAccess('ada@example.com', 'Remove');
    await chooseAccess('bob@example.com', 'Editor');
    await chooseGeneralAccess(SIGNED_IN);
    await pointerClick(dialog()?.querySelector('[role="checkbox"]'));
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [
            {
                path: notes,
                add: [
                    { id: testRef('bob@example.com'), read: true, write: true },
                    { id: 'dan@example.com', read: true, write: true },
                ],
                remove: ['ada@example.com'],
                visibility: 'public-read',
                visibilityExpiresAt: null,
                sharingRestricted: true,
            },
        ],
    ]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test('General access offers three choices, and the signed-in one lets people view or edit', async () => {
    await open();
    expect(generalAccess().textContent).toBe(RESTRICTED);
    expect(await generalAccessChoices()).toEqual([RESTRICTED, SIGNED_IN, ANYONE]);
    await chooseGeneralAccess(SIGNED_IN);
    expect(generalAccess().textContent).toBe(SIGNED_IN);
    await chooseRole('Editor');
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [expect.objectContaining({ add: [], remove: [], visibility: 'public-write' })],
    ]);
});

test('Anyone with the link waits for Save, with the line under it and no role beside it', async () => {
    await open();
    expect(dialog()?.textContent).not.toContain(PUBLIC_LINK_NOTE);
    await chooseGeneralAccess(SIGNED_IN);
    expect(dialog()?.textContent).not.toContain(PUBLIC_LINK_NOTE);

    await chooseGeneralAccess(ANYONE);
    expect(updateACL).not.toHaveBeenCalled();
    expect(triggers().map((trigger) => trigger.textContent)).toEqual(['Editor', 'Viewer', ANYONE]);
    expect(generalAccessText()).toBe(`${ANYONE}${PUBLIC_LINK_NOTE} · Add expiry`);

    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([[expect.objectContaining({ add: [], remove: [], visibility: 'link' })]]);
});

test('a save that only adds a person sends no general access, so it never reopens a link someone else closed', async () => {
    sharedPath = { ...notes, visibility: 'link' };
    ({ unmount } = await renderInDocument(createElement(RouteHarness)));
    await act(async () => showPath({ ...notes, visibility: 'private' }));
    await addByEnter('dan@example.com');
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [expect.objectContaining({ add: [{ id: 'dan@example.com', read: true, write: true }], remove: [] })],
    ]);
    expect(updateACL.mock.calls[0]?.[0]).not.toHaveProperty('visibility', expect.anything());
});

test("a save that leaves Editors can share alone sends no value for it, so it never undoes another owner's change", async () => {
    sharedPath = { ...notes, sharingRestricted: true };
    ({ unmount } = await renderInDocument(createElement(RouteHarness)));
    await act(async () => showPath({ ...notes, sharingRestricted: false }));
    await addByEnter('dan@example.com');
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [expect.objectContaining({ add: [{ id: 'dan@example.com', read: true, write: true }], remove: [] })],
    ]);
    expect(updateACL.mock.calls[0]?.[0]).not.toHaveProperty('sharingRestricted', expect.anything());
});

test('turning Editors can share off is a change: Esc asks first, and Save sends it alone', async () => {
    await open();
    await pointerClick(dialog()?.querySelector('[role="checkbox"]'));
    await pressEsc();
    const titles = [...document.querySelectorAll('[role="dialog"] h2')].map((h) => h.textContent);
    expect(titles).toContain('Discard changes?');
    expect(onOpenChange).not.toHaveBeenCalled();
    await unmount();

    await open();
    await pointerClick(dialog()?.querySelector('[role="checkbox"]'));
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([[{ path: notes, add: [], remove: [], sharingRestricted: true }]]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test('Editors can share put back as it was is no change, and follows another owner again', async () => {
    await openOnRoute();
    const checkbox = () => dialog()?.querySelector('[role="checkbox"]');
    await pointerClick(checkbox());
    await pointerClick(checkbox());
    expect(isChanged()).toBe(false);
    await savedElsewhere({ sharingRestricted: true });
    expect(checkbox()?.getAttribute('aria-checked')).toBe('false');
    expect(isChanged()).toBe(false);
});

test('Anyone with the link is not offered while public links are off, nor on a chat', async () => {
    publicLinks = false;
    await open();
    expect(await generalAccessChoices()).toEqual([RESTRICTED, SIGNED_IN]);
    await unmount();

    publicLinks = true;
    sharedPath = drivePath({ id: 'room', name: 'room', type: 'chat', mimeType: '', ownerId: ME });
    await open();
    expect(await generalAccessChoices()).toEqual([RESTRICTED, SIGNED_IN]);
});

test('a stored link shows as it is while public links are off, says it opens nothing, and can be changed away', async () => {
    publicLinks = false;
    sharedPath = { ...notes, visibility: 'link' };
    await open();
    expect(generalAccess().textContent).toBe(ANYONE);
    expect(dialog()?.textContent).toContain('Public links are turned off on this server, so this link opens nothing.');
    expect(dialog()?.textContent).not.toContain(PUBLIC_LINK_NOTE);
    await chooseGeneralAccess(RESTRICTED);
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([[expect.objectContaining({ visibility: 'private' })]]);
});

test('a save that fails stays open with the edits kept, and Cancel waits while a save runs', async () => {
    let fail = () => {};
    updateACL.mockImplementationOnce(
        () =>
            new Promise<void>((_resolve, reject) => {
                // The mutation hook toasts its failure before the dialog sees it.
                fail = () => {
                    const failure = new Error('offline');
                    onMutationError(failure);
                    reject(failure);
                };
            }),
    );
    await open();
    await addByEnter('dan@example.com');
    await pointerClick(button('Save'));
    await nextTask();
    expect(isDisabled(button('Cancel'))).toBe(true);
    expect(button('Save')?.getAttribute('aria-busy')).toBe('true');

    await act(async () => fail());
    await nextTask();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(people()).toContain('dan@example.com: Editor');
    expect(isDisabled(button('Cancel'))).toBe(false);
    expect(isDisabled(button('Save'))).toBe(false);

    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls.at(-1)).toEqual([
        expect.objectContaining({ add: [{ id: 'dan@example.com', read: true, write: true }], remove: [] }),
    ]);
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

test('the envelope closes Share and opens Email collaborators, also where the host drops the path', async () => {
    for (const host of [Harness, PageHarness]) {
        ({ unmount } = await renderInDocument(createElement(host)));
        await pointerClick(dialog()?.querySelector('button[aria-label="Email collaborators"]'));
        await nextTask();
        expect(onOpenChange.mock.calls).toEqual([[false]]);
        const titles = [...document.querySelectorAll('[role="dialog"] h2')].map((h) => h.textContent);
        expect([host.name, ...titles]).toEqual([host.name, 'Email collaborators']);
        await unmount();
        onOpenChange.mockClear();
    }
});

test('another item opens with its own list, and a refetch of the same item keeps the edits', async () => {
    ({ unmount } = await renderInDocument(createElement(RouteHarness)));
    await addByEnter('dan@example.com');
    await act(async () => showPath({ ...notes, updatedAt: new Date('2026-09-21T09:00:00Z') }));
    expect(people()).toContain('dan@example.com: Editor');

    await act(async () => showPath(plans));
    expect(dialog()?.querySelector('h2')?.textContent).toBe('Share Plans');
    expect(people()).toEqual(['Olivia Owner: Owner', 'erin@example.com: Viewer', 'carol@example.com: Viewer']);
});

test('Email collaborators for one item closes when the host moves to another', async () => {
    ({ unmount } = await renderInDocument(createElement(RouteHarness)));
    await pointerClick(dialog()?.querySelector('button[aria-label="Email collaborators"]'));
    await nextTask();
    const titles = () => [...document.querySelectorAll('[role="dialog"] h2')].map((h) => h.textContent);
    expect(titles()).toEqual(['Email collaborators']);
    await act(async () => showPath(plans));
    await nextTask();
    expect(titles()).toEqual([]);
});

test('the owner shares with a team from the footer menu', async () => {
    const teamId = 'design0123456789abcdefghijklmnop';
    myTeams = [team(teamId)];
    await open();
    await pointerClick(button('Share with team'));
    await pointerClick(
        [...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent === 'Design'),
    );
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [expect.objectContaining({ add: [{ id: teamOwnerId(teamId), read: true, write: true }], remove: [] })],
    ]);
});

test('a viewer who may only look sees the list and Close alone', async () => {
    isGuest = true;
    await open();
    expect(dialog()?.textContent).toContain('You can view who has access.');
    expect(dialog()?.querySelector('input[placeholder="Add people by name or email…"]')).toBeNull();
    expect(footerButtons().map((b) => b.textContent)).toEqual(['Close']);

    // Four people collapse the list under a header the keyboard opens.
    const header = dialog()?.querySelector('button[aria-expanded]');
    if (!header) throw new Error('the list has no header button');
    expect(header.textContent).toBe('People with access');
    expect(header.getAttribute('aria-expanded')).toBe('false');
    await act(async () => pressKey(header, 'Enter'));
    expect(header.getAttribute('aria-expanded')).toBe('true');

    await pointerClick(button('Close'));
    expect(onOpenChange.mock.calls).toEqual([[false]]);
});

// The server keeps the ACL of an item in the trash as it is, so its restore shares it again.
test('the owner of an item in the trash sees the list and Close alone', async () => {
    sharedPath = { ...notes, trashedAt: new Date('2026-09-21T09:00:00Z') };
    await open();
    expect(dialog()?.textContent).toContain('You can view who has access.');
    expect(dialog()?.querySelector('input[placeholder="Add people by name or email…"]')).toBeNull();
    expect(footerButtons().map((b) => b.textContent)).toEqual(['Close']);
});

// Chat's share summary opens Share for every member, and the server refuses a save from one who may not write.
test('a member who may not write sees the list, a line that says so and Close alone', async () => {
    isEffectiveOwner = false;
    sharedPath = sharedNotes({ ...MY_EDITOR_ENTRY, write: false });
    await open();
    expect(dialog()?.textContent).toContain('You can view who has access.');
    expect(dialog()?.textContent).not.toContain('Sharing is restricted by the owner.');
    expect(dialog()?.querySelector('input[placeholder="Add people by name or email…"]')).toBeNull();
    expect(footerButtons().map((b) => b.textContent)).toEqual(['Close']);
});

test('an editor edits the list, unless the owner restricted sharing', async () => {
    isEffectiveOwner = false;
    sharedPath = sharedNotes(MY_EDITOR_ENTRY);
    await open();
    expect(dialog()?.querySelector('input[placeholder="Add people by name or email…"]')).not.toBeNull();
    expect(footerButtons().map((b) => b.textContent)).toEqual(['Cancel', 'Save']);
    // Only an owner sets who may share.
    expect(dialog()?.textContent).not.toContain('Editors can share');
    await unmount();

    sharedPath = { ...sharedNotes(MY_EDITOR_ENTRY), sharingRestricted: true };
    await open();
    expect(dialog()?.textContent).toContain('Sharing is restricted by the owner.');
    expect(footerButtons().map((b) => b.textContent)).toEqual(['Close']);
});

// The server refuses their save, so the dialog offers none: they may change the content, not who has access.
test('someone who edits only through the signed-in link, by-name viewer or not, sees the list and Close alone', async () => {
    isEffectiveOwner = false;
    for (const entry of [undefined, { ...MY_EDITOR_ENTRY, write: false }]) {
        sharedPath = { ...sharedNotes(entry), visibility: 'public-write' };
        await open();
        await nextTask();
        expect(dialog()?.textContent).toContain('You can view who has access.');
        expect(dialog()?.querySelector('input[placeholder="Add people by name or email…"]')).toBeNull();
        expect(footerButtons().map((b) => b.textContent)).toEqual(['Close']);
        await unmount();
    }
});

test('an editor by name, through a team or through a folder above edits the list, as the owner does', async () => {
    // A team id in the shape the server hands out, as the server matches only those.
    const teamId = 'abcdef0123456789abcdef0123456789';
    myTeams = [team(teamId)];
    const byTeam = { id: testRef(teamOwnerId(teamId)), read: true, write: true };
    const above = { ...sharedNotes(MY_EDITOR_ENTRY), id: 'projects', name: 'Projects' };
    const below = { ...sharedNotes(), parentId: above.id, visibility: 'public-write' } as const;
    for (const [path, chain] of [
        [notes, []],
        [{ ...sharedNotes(MY_EDITOR_ENTRY), visibility: 'public-write' }, []],
        [{ ...sharedNotes(byTeam), visibility: 'public-write' }, []],
        [below, [above]],
    ] as const) {
        isEffectiveOwner = path === notes;
        sharedPath = path;
        breadcrumb = [...chain];
        await open();
        await nextTask();
        expect(dialog()?.querySelector('input[placeholder="Add people by name or email…"]')).not.toBeNull();
        expect(button('Save')).toBeDefined();
        await unmount();
    }
});

// Who may edit and who may only look see the same name for the general access, with the role it gives beside it.
test('an open link reads the same to whoever opens Share, with the role it gives beside it', async () => {
    sharedPath = { ...notes, visibility: 'public-read' };
    await open();
    expect(generalAccess().textContent).toBe(SIGNED_IN);
    expect(field('Link permission').textContent).toBe('Viewer');
    await unmount();

    isGuest = true;
    sharedPath = { ...notes, visibility: 'public-write' };
    await open();
    expect(dialog()?.textContent).toContain(`${SIGNED_IN}They sign in to open itEditor`);
    expect(dialog()?.textContent).not.toContain('authenticated');
    await unmount();

    sharedPath = { ...notes, visibility: 'link' };
    await open();
    expect(dialog()?.textContent).toContain(`${ANYONE}No sign-in neededViewer`);
    expect(dialog()?.textContent).not.toContain(PUBLIC_LINK_NOTE);
});

// Monday 21 December 2026, mid-morning on this machine's clock; an end is the local midnight after the last day.
const TODAY = new Date(2026, 11, 21, 10, 0);
const endAfter = (year: number, month: number, day: number) => new Date(year, month, day + 1);
// The trigger that names the day General access ends, and the line that says it expired.
const endTrigger = () =>
    [...(dialog()?.querySelectorAll('button') ?? [])].find((b) =>
        /^(Add expiry|Access expires )/.test(b.textContent ?? ''),
    );
const lastDay = () => endTrigger()?.textContent;
const endedLine = () =>
    [...(dialog()?.querySelectorAll('span') ?? [])].find((part) => part.textContent?.startsWith('Access expired on '))
        ?.textContent;
const focusedDay = () => document.activeElement?.closest('[data-day]')?.getAttribute('data-day');
const popover = () => document.querySelector('[data-slot="popover-content"]');
const dayButton = (isoDate: string) => {
    const day = popover()?.querySelector<HTMLButtonElement>(`[data-day="${isoDate}"] button`);
    if (!day) throw new Error(`the calendar shows no ${isoDate}`);
    return day;
};
const popoverButton = (label: string) =>
    [...(popover()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label);

test('Add expiry shows under an access that is not Restricted, and its calendar opens on this month', async () => {
    setSystemTime(TODAY);
    await open();
    expect(endTrigger()).toBeUndefined();
    await chooseGeneralAccess(ANYONE);
    expect(lastDay()).toBe('Add expiry');

    await pointerClick(endTrigger());
    expect(popover()?.querySelector('[aria-selected="true"]')).toBeNull();
    expect(popoverButton('Remove expiry')).toBeUndefined();

    await pointerClick(dayButton('2026-12-30'));
    expect(lastDay()).toBe('Access expires 30 Dec 2026');
    expect(generalAccess().textContent).toBe(ANYONE);
    expect(updateACL).not.toHaveBeenCalled();
    await pointerClick(popoverButton('Done'));
    await nextTask();
    expect(popover()).toBeNull();

    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [expect.objectContaining({ visibility: 'link', visibilityExpiresAt: endAfter(2026, 11, 30) })],
    ]);
});

test("the calendar's Remove expiry removes the date, gives the focus back to the trigger, and Save sends it with its access", async () => {
    setSystemTime(TODAY);
    sharedPath = { ...notes, visibility: 'link', visibilityExpiresAt: endAfter(2027, 0, 20) };
    await open();
    expect(lastDay()).toBe('Access expires 20 Jan 2027');
    await pointerClick(endTrigger());
    await act(async () => popoverButton('Remove expiry')?.focus());
    await pointerClick(popoverButton('Remove expiry'));
    await nextTask();
    expect(popover()).toBeNull();
    expect(lastDay()).toBe('Add expiry');
    expect(document.activeElement).toBe(endTrigger() ?? null);
    expect(updateACL).not.toHaveBeenCalled();

    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [{ path: sharedPath, add: [], remove: [], visibility: 'link', visibilityExpiresAt: null }],
    ]);
});

test('a date edit keeps the access it was made on, even after another sharer made the item Restricted', async () => {
    setSystemTime(TODAY);
    sharedPath = { ...notes, visibility: 'link', visibilityExpiresAt: endAfter(2027, 0, 20) };
    ({ unmount } = await renderInDocument(createElement(RouteHarness)));
    await pointerClick(endTrigger());
    await pointerClick(popoverButton('Remove expiry'));
    await nextTask();
    await addByEnter('dan@example.com');
    const restricted: DrivePath = { ...notes, visibility: 'private' };
    await act(async () => showPath(restricted));
    expect(generalAccess().textContent).toBe(ANYONE);
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [
            {
                path: restricted,
                add: [{ id: 'dan@example.com', read: true, write: true }],
                remove: [],
                visibility: 'link',
                visibilityExpiresAt: null,
            },
        ],
    ]);
});

test('the calendar offers days from tomorrow on, with the focus on the last day while it can be picked', async () => {
    setSystemTime(TODAY);
    sharedPath = { ...notes, visibility: 'public-read', visibilityExpiresAt: endAfter(2026, 11, 31) };
    await open();
    await pointerClick(endTrigger());
    expect(dayButton('2026-12-20').disabled).toBe(true);
    expect(dayButton('2026-12-21').disabled).toBe(true);
    expect(dayButton('2026-12-22').disabled).toBe(false);
    expect(popover()?.querySelector('[aria-selected="true"]')?.getAttribute('data-day')).toBe('2026-12-31');
    expect(focusedDay()).toBe('2026-12-31');
    await unmount();

    // An access that ends tonight has today as its last day, which can't be picked again.
    sharedPath = { ...notes, visibility: 'public-read', visibilityExpiresAt: endAfter(2026, 11, 21) };
    await open();
    await pointerClick(endTrigger());
    expect(popover()?.querySelector('[aria-selected="true"]')?.getAttribute('data-day')).toBe('2026-12-21');
    expect(focusedDay()).toBe('2026-12-22');
});

// 31 January 2027 is a Sunday, so its month shows no day after it.
test.each([
    { name: 'Add expiry', end: null, reads: 'Add expiry' },
    { name: 'an access that ends tonight', end: endAfter(2027, 0, 31), reads: 'Access expires 31 Jan 2027' },
])('on the last day of a month $name opens the next month, with the focus on its first day', async ({ end, reads }) => {
    setSystemTime(new Date(2027, 0, 31, 10, 0));
    sharedPath = { ...notes, visibility: 'link', visibilityExpiresAt: end };
    await open();
    expect(lastDay()).toBe(reads);
    await pointerClick(endTrigger());
    expect(popover()?.querySelector('[role="grid"]')?.getAttribute('aria-label')).toBe('February 2027');
    expect(focusedDay()).toBe('2027-02-01');
});

test('a day picked with Enter and Done change the date without saving', async () => {
    setSystemTime(TODAY);
    sharedPath = { ...notes, visibility: 'public-read', visibilityExpiresAt: endAfter(2026, 11, 31) };
    await open();
    await pointerClick(endTrigger());

    // A day takes Enter as a click, which picks it and submits nothing.
    await act(async () => pressKey(dayButton('2026-12-24'), 'Enter'));
    expect(lastDay()).toBe('Access expires 24 Dec 2026');
    await pointerClick(popoverButton('Done'));
    await nextTask();
    expect(popover()).toBeNull();
    expect(updateACL).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();

    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [
            {
                path: sharedPath,
                add: [],
                remove: [],
                visibility: 'public-read',
                visibilityExpiresAt: endAfter(2026, 11, 24),
            },
        ],
    ]);
});

test('an end saved east of here, at 23:00 by this clock, still reads as that day and selects it', async () => {
    setSystemTime(TODAY);
    sharedPath = { ...notes, visibility: 'link', visibilityExpiresAt: new Date(2027, 0, 20, 23) };
    await open();
    expect(lastDay()).toBe('Access expires 20 Jan 2027');
    await pointerClick(endTrigger());
    expect(popover()?.querySelector('[aria-selected="true"]')?.getAttribute('data-day')).toBe('2027-01-20');
});

test('Esc closes the calendar and not the dialog', async () => {
    setSystemTime(TODAY);
    sharedPath = { ...notes, visibility: 'link', visibilityExpiresAt: endAfter(2027, 0, 20) };
    await open();
    await pointerClick(endTrigger());
    await pointerClick(dayButton('2027-01-22'));
    await act(async () => {
        dayButton('2027-01-22').dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
    });
    await nextTask();
    expect(popover()).toBeNull();
    const titles = [...document.querySelectorAll('[role="dialog"] h2')].map((h) => h.textContent);
    expect(titles).toEqual(['Share Notes']);
    expect(lastDay()).toBe('Access expires 22 Jan 2027');
});

test('a role switch keeps the date just picked, and another access starts without one', async () => {
    setSystemTime(TODAY);
    sharedPath = { ...notes, visibility: 'public-read', visibilityExpiresAt: endAfter(2027, 2, 31) };
    await open();
    await pointerClick(endTrigger());
    await pointerClick(dayButton('2027-03-30'));
    await pointerClick(popoverButton('Done'));
    await nextTask();
    await chooseRole('Editor');
    expect(lastDay()).toBe('Access expires 30 Mar 2027');
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [expect.objectContaining({ visibility: 'public-write', visibilityExpiresAt: endAfter(2027, 2, 30) })],
    ]);
    await unmount();

    updateACL.mockClear();
    await open();
    await chooseGeneralAccess(ANYONE);
    expect(lastDay()).toBe('Add expiry');
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [expect.objectContaining({ visibility: 'link', visibilityExpiresAt: null })],
    ]);
});

test('a role switch follows the date another sharer sets, and sends it', async () => {
    setSystemTime(TODAY);
    sharedPath = { ...notes, visibility: 'public-read' };
    await openOnRoute();
    await chooseRole('Editor');
    const end = endAfter(2027, 2, 31);
    await savedElsewhere({ visibilityExpiresAt: end });
    expect(lastDay()).toBe('Access expires 31 Mar 2027');
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [{ path: sharedPath, add: [], remove: [], visibility: 'public-write', visibilityExpiresAt: end }],
    ]);
});

test('a role switch never reopens an access another sharer closed, nor carries over to another access', async () => {
    sharedPath = { ...notes, visibility: 'public-read' };
    await openOnRoute();
    await chooseRole('Editor');
    await savedElsewhere({ visibility: 'private' });
    expect(generalAccess().textContent).toBe(RESTRICTED);
    expect(isChanged()).toBe(false);
    await addByEnter(DAN.id);
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [{ path: sharedPath, add: [{ id: DAN.id, read: true, write: true }], remove: [] }],
    ]);
    await unmount();

    sharedPath = { ...notes, visibility: 'public-read' };
    await openOnRoute();
    await chooseRole('Editor');
    await savedElsewhere({ visibility: 'link' });
    await chooseGeneralAccess(RESTRICTED);
    await chooseGeneralAccess(ANYONE);
    await savedElsewhere({ visibility: 'public-read' });
    expect(field('Link permission').textContent).toBe('Viewer');
    expect(isChanged()).toBe(false);
});

test('a general access put back as it was is no change, and follows another sharer again', async () => {
    setSystemTime(TODAY);
    sharedPath = { ...notes, visibility: 'public-read', visibilityExpiresAt: endAfter(2027, 0, 20) };
    await openOnRoute();
    await chooseRole('Editor');
    await pointerClick(endTrigger());
    await pointerClick(dayButton('2027-01-22'));
    await pointerClick(dayButton('2027-01-20'));
    await pointerClick(popoverButton('Done'));
    await nextTask();
    // The role is still changed, and a date put back no longer pins the access.
    expect(isChanged()).toBe(true);
    await savedElsewhere({ visibilityExpiresAt: endAfter(2027, 2, 31) });
    expect(lastDay()).toBe('Access expires 31 Mar 2027');
    await chooseRole('Viewer');
    expect(isChanged()).toBe(false);
    await savedElsewhere({ visibility: 'public-write' });
    expect(field('Link permission').textContent).toBe('Editor');

    await savedElsewhere({ visibility: 'link', visibilityExpiresAt: null });
    await chooseGeneralAccess(RESTRICTED);
    await chooseGeneralAccess(ANYONE);
    expect(isChanged()).toBe(false);
    await savedElsewhere({ visibility: 'private' });
    expect(generalAccess().textContent).toBe(RESTRICTED);
});

test('back on the choice the item has, its role and its date come back with it', async () => {
    setSystemTime(TODAY);
    sharedPath = { ...notes, visibility: 'public-write', visibilityExpiresAt: endAfter(2027, 0, 20) };
    await openOnRoute();
    await chooseGeneralAccess(ANYONE);
    await chooseGeneralAccess(SIGNED_IN);
    expect(field('Link permission').textContent).toBe('Editor');
    expect(lastDay()).toBe('Access expires 20 Jan 2027');
    expect(isChanged()).toBe(false);
});

test('another access picked here is sent, even after another sharer made the item Restricted', async () => {
    sharedPath = { ...notes, visibility: 'public-read' };
    await openOnRoute();
    await chooseGeneralAccess(ANYONE);
    await savedElsewhere({ visibility: 'private' });
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [{ path: sharedPath, add: [], remove: [], visibility: 'link', visibilityExpiresAt: null }],
    ]);
});

test('Restricted picked on a dated access is sent without a date', async () => {
    setSystemTime(TODAY);
    sharedPath = { ...notes, visibility: 'link', visibilityExpiresAt: endAfter(2027, 0, 20) };
    await open();
    await chooseGeneralAccess(RESTRICTED);
    expect(endTrigger()).toBeUndefined();
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [{ path: sharedPath, add: [], remove: [], visibility: 'private', visibilityExpiresAt: null }],
    ]);
});

test('an access whose date passed reads Restricted with a line that says it ended, until another is picked', async () => {
    setSystemTime(TODAY);
    sharedPath = { ...notes, visibilityExpiresAt: endAfter(2026, 10, 30) };
    await open();
    expect(generalAccess().textContent).toBe(RESTRICTED);
    expect(endedLine()).toBe('Access expired on 30 Nov 2026');
    expect(endTrigger()).toBeUndefined();
    expect(await generalAccessChoices()).toEqual([RESTRICTED, SIGNED_IN, ANYONE]);

    await chooseGeneralAccess(SIGNED_IN);
    expect(endedLine()).toBeUndefined();
    expect(lastDay()).toBe('Add expiry');
});

test('someone who may only look sees when the access ends, with nothing to change it, and nothing once it ended', async () => {
    setSystemTime(TODAY);
    isGuest = true;
    sharedPath = { ...notes, visibility: 'link', visibilityExpiresAt: endAfter(2027, 0, 20) };
    await open();
    expect(dialog()?.textContent).toContain(`${ANYONE}No sign-in needed · Access expires 20 Jan 2027Viewer`);
    expect(endTrigger()).toBeUndefined();
    await unmount();

    sharedPath = { ...notes, visibilityExpiresAt: endAfter(2026, 10, 30) };
    await open();
    expect(dialog()?.textContent).toContain(`${RESTRICTED}Only people with access`);
    expect(dialog()?.textContent).not.toContain('2026');
});

const FOLDER = { type: 'folder', mimeType: DRIVE_MIME_FOLDER, ownerId: ME } as const;
const projects = drivePath({ ...FOLDER, id: 'projects', name: 'Projects', visibility: 'link' });
const shared = drivePath({ ...FOLDER, id: 'b', name: 'B', visibility: 'public-write' });
// Notes in a folder, whose breadcrumb a test sets.
const inFolder: DrivePath = { ...notes, parentId: 'projects' };
const INHERITED = 'Same as /Projects';
// The words of the General access section, without the line for Editors can share and the options Radix keeps in a hidden
// select for the form.
const generalAccessText = () => {
    const title = [...(dialog()?.querySelectorAll('h4') ?? [])].find((h) => h.textContent === 'General access');
    const section = title?.parentElement?.cloneNode(true);
    if (!(section instanceof HTMLElement)) throw new Error('the dialog has no General access');
    for (const part of section.querySelectorAll('h4, select, label')) part.remove();
    return section.textContent;
};

test('an item only its folder opens shows the access the folder gives, and the menu names the folder', async () => {
    sharedPath = inFolder;
    breadcrumb = [projects];
    await open();
    expect(generalAccess().textContent).toBe(ANYONE);
    expect(generalAccessText()).toBe(`${ANYONE}No sign-in needed · (inherited from /Projects)Viewer`);
    expect(await generalAccessChoices(INHERITED)).toEqual([INHERITED, SIGNED_IN, ANYONE]);
});

test('an inherited access shows the role it gives and the day it ends', async () => {
    sharedPath = inFolder;
    breadcrumb = [{ ...shared, visibilityExpiresAt: endAfter(2027, 0, 20) }];
    await open();
    expect(generalAccessText()).toBe(
        `${SIGNED_IN}They sign in to open it · (inherited from /B) · Access expires 20 Jan 2027Editor`,
    );
    expect(endTrigger()).toBeUndefined();
});

test('a second folder that opens the item for something else has a row under the first, with its end date', async () => {
    sharedPath = inFolder;
    breadcrumb = [{ ...shared, visibilityExpiresAt: endAfter(2027, 0, 20) }, projects];
    await open();
    expect(generalAccessText()).toBe(
        `${ANYONE}No sign-in needed · (inherited from /Projects)Viewer` +
            `${SIGNED_IN}They sign in to open it · (inherited from /B) · Access expires 20 Jan 2027Editor`,
    );
});

test('an item with an access of its own keeps it, with a row for what each folder gives', async () => {
    breadcrumb = [shared, projects];
    sharedPath = { ...inFolder, visibility: 'public-read' };
    await open();
    expect(generalAccess().textContent).toBe(SIGNED_IN);
    expect(generalAccessText()).toBe(
        `${SIGNED_IN}They sign in to open it · Add expiryViewer` +
            `${ANYONE}No sign-in needed · (inherited from /Projects)Viewer` +
            `${SIGNED_IN}They sign in to open it · (inherited from /B)Editor`,
    );
});

test('a save that only adds a person to an item its folder opens sends no general access', async () => {
    sharedPath = inFolder;
    breadcrumb = [projects];
    await open();
    await addByEnter('dan@example.com');
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([
        [
            {
                path: inFolder,
                add: [{ id: 'dan@example.com', read: true, write: true }],
                remove: [],
                sharingRestricted: undefined,
            },
        ],
    ]);
});

test('an own access picked and then the inherited one again sends nothing', async () => {
    sharedPath = inFolder;
    breadcrumb = [projects];
    await open();
    await chooseGeneralAccess(SIGNED_IN);
    expect(generalAccess().textContent).toBe(SIGNED_IN);
    await chooseGeneralAccess(INHERITED);
    expect(generalAccess().textContent).toBe(ANYONE);
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL).not.toHaveBeenCalled();
});

test('an own access that expired is not mentioned while a folder opens the item', async () => {
    setSystemTime(TODAY);
    sharedPath = { ...inFolder, visibilityExpiresAt: endAfter(2026, 10, 30) };
    breadcrumb = [projects];
    await open();
    expect(generalAccess().textContent).toBe(ANYONE);
    expect(endedLine()).toBeUndefined();
});

test('while public links are off a stored link keeps its note, beside what a folder gives', async () => {
    publicLinks = false;
    sharedPath = { ...inFolder, visibility: 'link' };
    breadcrumb = [{ ...shared, visibility: 'public-read' }];
    await open();
    expect(generalAccess().textContent).toBe(ANYONE);
    expect(generalAccessText()).toContain(
        'Public links are turned off on this server, so this link opens nothing. · Add expiry' +
            `${SIGNED_IN}They sign in to open it · (inherited from /B)Viewer`,
    );
});

test.each([
    { name: 'an owner', guest: false },
    { name: 'someone who may only look', guest: true },
])('$name reads no Restricted until the folders are known', async ({ guest }) => {
    sharedPath = inFolder;
    isGuest = guest;
    const { promise: answered, resolve: answer } = Promise.withResolvers<void>();
    breadcrumbAnswered = answered;
    await open();
    expect(generalAccessText()).toBe('');
    await act(async () => answer());
    await nextTask();
    expect(generalAccessText()).toContain(RESTRICTED);
});

// The dialog where the breadcrumb fails at once, with no retry to wait for.
async function openWithoutFolders() {
    breadcrumbStatus = 500;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ({ unmount } = await renderInDocument(createElement(QueryClientProvider, { client }, createElement(Harness))));
    await nextTask();
}
const FOLDERS_FAILED = 'Could not load what the folders above give';

test('a private item whose folders fail to load says so, and can still be opened to anyone', async () => {
    sharedPath = inFolder;
    await openWithoutFolders();
    expect(generalAccessText()).toBe(`${RESTRICTED}${FOLDERS_FAILED}`);
    expect(await generalAccessChoices()).toEqual([RESTRICTED, SIGNED_IN, ANYONE]);
    await chooseGeneralAccess(ANYONE);
    await pointerClick(button('Save'));
    await nextTask();
    expect(updateACL.mock.calls).toEqual([[expect.objectContaining({ visibility: 'link' })]]);
});

test('someone who may only look reads that the folders failed to load', async () => {
    sharedPath = inFolder;
    isGuest = true;
    await openWithoutFolders();
    expect(generalAccessText()).toBe(`${RESTRICTED}${FOLDERS_FAILED}`);
});

test('Restricted picked over an own link claims nothing about folders that are loading or failed', async () => {
    sharedPath = { ...inFolder, visibility: 'link' };
    breadcrumbAnswered = new Promise(() => {});
    await open();
    await chooseGeneralAccess(RESTRICTED);
    expect(generalAccessText()).toBe('');
    await unmount();

    breadcrumbAnswered = undefined;
    await openWithoutFolders();
    await chooseGeneralAccess(RESTRICTED);
    expect(generalAccessText()).toBe(`${RESTRICTED}${FOLDERS_FAILED}`);
});

test('a screen reader hears which folder an access comes from', async () => {
    sharedPath = inFolder;
    breadcrumb = [projects];
    await open();
    const line = document.getElementById(generalAccess().getAttribute('aria-describedby') ?? '');
    expect(line?.textContent).toBe('No sign-in needed · (inherited from /Projects)');
});

// What someone who may only look reads, one row per access in force.
test.each<{ name: string; own?: DriveVisibility; above: DrivePath[]; links?: boolean; reads: string }>([
    {
        name: "a folder's access",
        above: [{ ...projects, visibilityExpiresAt: endAfter(2027, 0, 20) }],
        reads: `${ANYONE}No sign-in needed · (inherited from /Projects) · Access expires 20 Jan 2027Viewer`,
    },
    {
        name: "its own and a folder's",
        own: 'link',
        above: [shared],
        reads: `${ANYONE}No sign-in neededViewer${SIGNED_IN}They sign in to open it · (inherited from /B)Editor`,
    },
    {
        name: 'Restricted for an own link while public links are off',
        own: 'link',
        above: [],
        links: false,
        reads: `${RESTRICTED}Only people with access`,
    },
    {
        name: "a folder's access and not the own link while public links are off",
        own: 'link',
        above: [{ ...shared, visibility: 'public-read' }],
        links: false,
        reads: `${SIGNED_IN}They sign in to open it · (inherited from /B)Viewer`,
    },
])('someone who may only look reads $name', async ({ own = 'private', above, links = true, reads }) => {
    isGuest = true;
    publicLinks = links;
    sharedPath = { ...inFolder, visibility: own };
    breadcrumb = above;
    await open();
    expect(generalAccessText()).toBe(reads);
});
