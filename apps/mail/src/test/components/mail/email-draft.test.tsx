// A forward's parts are fetched and attached once, while the forward has no saved draft: a composer that
// opens on the saved draft already holds them, so it fetches none of them again. The route drops them from
// history state only once a saved draft holds them all. A send with no recipient, or with neither a subject nor a
// message, says so under To or Subject and focuses it. Cmd+Enter sends, except while a dialog or a list is open, and
// a running send keeps Send's label beside a spinner. Send waits for a file still on its way to the draft. A send refused
// because the draft lost a file leaves the composer open without that chip, and the next one goes. A linked document's
// share question names a recipient on this server with no account, unless they can read it already. A team mailbox
// with aliases picks the address it writes from, and keeps showing one removed while the draft is open.
import { afterEach, describe, expect, jest, mock, test } from 'bun:test';
import type { Editor } from '@tiptap/react';
import type { MailAccount } from '@workspace/lib/mail';
import { waitUntil } from '@workspace/lib/test/wait-until';
import type { AttachmentReference } from '@workspace/lib/types/drive-reference';
import type { FileSubject } from '@workspace/lib/types/file-subject';
import type { EmailDraft as EmailDraftType, NewDraft, SendDraftOptions } from '@workspace/lib/types/mail';
import { drivePath } from '@workspace/ui/test/drive-path';
import { type } from '@workspace/ui/test/form-contract';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import type { ComponentProps, ReactElement, ReactNode } from 'react';

installHappyDom();

const { act, createElement, useState } = await import('react');
const { AppError, onMutationError } = await import('@workspace/lib/api-error');
const { AuthProvider } = await import('@workspace/lib/auth');
const { MailAccountProvider } = await import('@workspace/lib/mail');
const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } = await import('@tanstack/react-router');
const { EmailDraft, EmailDraftToolbar } = await import('../../../components/mail/email-draft');

let unmount = async () => {};
afterEach(() => unmount());

const fetched: string[] = [];
// The network a test stands up; by default there is none.
let network = async (_url: string, _init?: RequestInit): Promise<Response> => {
    throw new TypeError('A component test has no network');
};
globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
        fetched.push(String(input));
        return network(String(input), init);
    },
    { preconnect: () => {} },
);

const part: FileSubject = {
    mail: { ownerId: 'u1', messageId: 'm1', index: 0 },
    part: { filename: 'menu.pdf', contentType: 'application/pdf', size: 10 },
    attachment: true,
};

const savedForward: EmailDraftType = {
    id: 'draft-1',
    subject: 'FW: Lunch',
    fromShort: 'Alice',
    fromAddress: 'alice@test.eigen.is',
    toShort: 'Bob',
    toAddress: 'bob@test.eigen.is',
    recipientsAll: 'bob@test.eigen.is',
    textShort: 'quoted',
    date: new Date('2026-09-15T10:00:00Z'),
    receivedAt: new Date('2026-09-15T10:00:00Z'),
    isRead: true,
    isFlagged: false,
    isDraft: true,
    isReplied: false,
    hasAttachments: true,
    mailbox: 'Drafts',
    size: 100,
    attachments: [
        { filename: 'menu.pdf', contentType: 'application/pdf', index: 0, size: 10, content: new Uint8Array(10) },
    ],
    html: '<p>quoted</p>',
    text: 'quoted',
};

// The composer lives under a route, as in the app.
async function renderUnderRoute(composer: ReactElement) {
    const router = createRouter({
        routeTree: createRootRoute({ component: () => composer }),
        history: createMemoryHistory(),
    });
    await router.load();
    ({ unmount } = await renderInDocument(
        createElement(AuthProvider, null, createElement(RouterProvider, { router })),
    ));
}

async function openComposer(email: EmailDraftType | null) {
    fetched.length = 0;
    const composer = createElement(EmailDraft, {
        email,
        prefillDraft: { subject: 'FW: Lunch', html: '<p>quoted</p>', text: 'quoted' },
        forwardedParts: [part],
        sendDraft: async () => {},
        onAutoSave: async () => savedForward,
        isSending: false,
        onPreparingSendChange: () => {},
        onAttachingChange: () => {},
        filePickerOpen: false,
        onFilePickerOpenChange: () => {},
    });
    await renderUnderRoute(composer);
    await act(async () => {});
    return fetched.filter((url) => url.includes('/attachment/0/menu.pdf'));
}

test('a fresh forward fetches the part it carries', async () => {
    expect(await openComposer(null)).toHaveLength(1);
});

test('a forward reopened on its saved draft fetches no part again', async () => {
    expect(await openComposer(savedForward)).toEqual([]);
});

test('a forward whose first save ran while its part uploaded reports the parts saved only once a save holds it', async () => {
    let download = (_response: Response) => {};
    network = async (url, init) => {
        if (init?.method === 'POST') {
            return Response.json({ tempId: 't1', filename: 'menu.pdf', size: 10, contentType: 'application/pdf' });
        }
        if (url.includes('/attachment/0/menu.pdf')) return new Promise((resolve) => (download = resolve));
        throw new TypeError(`no route for ${url}`);
    };
    const saves: (string[] | undefined)[] = [];
    let partsSaved = 0;
    jest.useFakeTimers();
    try {
        await renderUnderRoute(
            createElement(EmailDraft, {
                email: null,
                prefillDraft: { subject: 'FW: Lunch', html: '<p>quoted</p>', text: 'quoted' },
                forwardedParts: [part],
                sendDraft: async () => {},
                onAutoSave: async (_draft, options) => {
                    saves.push(options?.tempAttachmentIds);
                    return {
                        ...savedForward,
                        attachments: options?.tempAttachmentIds ? savedForward.attachments : [],
                    };
                },
                onForwardedPartsSaved: () => partsSaved++,
                isSending: false,
                onPreparingSendChange: () => {},
                onAttachingChange: () => {},
                filePickerOpen: false,
                onFilePickerOpenChange: () => {},
            }),
        );
        const subject = document.querySelector('#subject');
        if (!(subject instanceof HTMLInputElement)) throw new Error('no subject field');
        await type(subject, 'FW: Lunch!');
        await act(async () => void jest.advanceTimersByTime(3000));
        expect(saves).toEqual([undefined]);
        expect(partsSaved).toBe(0);

        await act(async () => download(new Response(new Uint8Array(10))));
        expect(partsSaved).toBe(0);
        await act(async () => void jest.advanceTimersByTime(3000));
        expect(saves).toEqual([undefined, ['t1']]);
        expect(partsSaved).toBe(1);
    } finally {
        jest.useRealTimers();
        network = async () => {
            throw new TypeError('A component test has no network');
        };
    }
});

async function openNewMail(to = '') {
    const sendDraft = mock(async () => {});
    await renderUnderRoute(
        createElement(EmailDraft, {
            email: null,
            to,
            sendDraft,
            onAutoSave: async () => savedForward,
            isSending: false,
            onPreparingSendChange: () => {},
            onAttachingChange: () => {},
            filePickerOpen: false,
            onFilePickerOpenChange: () => {},
        }),
    );
    return sendDraft;
}

const send = () =>
    act(async () => {
        document.querySelector('#draft-form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

function input(id: string): HTMLInputElement {
    const element = document.getElementById(id);
    if (!(element instanceof HTMLInputElement)) throw new Error(`no ${id} field`);
    return element;
}

// Off a Mac, which happy-dom says it is not, Mod is Ctrl.
const pressModEnter = (target: Element = document.body) =>
    act(async () => {
        target.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }),
        );
    });

test('a send with no recipient says so under To and focuses it, with no alert', async () => {
    const sendDraft = await openNewMail();
    await send();
    expect(input('to').getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement?.id).toBe('to');
    expect(document.body.textContent).toContain('Add at least one recipient');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(sendDraft).not.toHaveBeenCalled();

    await type(input('to'), 'bob@test.eigen.is');
    expect(input('to').getAttribute('aria-invalid')).toBeNull();
});

test('a send with neither a subject nor a message says so under Subject and focuses it', async () => {
    const sendDraft = await openNewMail('bob@test.eigen.is');
    await send();
    expect(input('subject').getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement?.id).toBe('subject');
    expect(document.body.textContent).toContain('Add a subject or a message');
    expect(sendDraft).not.toHaveBeenCalled();
});

test('Cmd+Enter sends, and does nothing while a dialog or an alert dialog is open over the draft', async () => {
    const sendDraft = await openNewMail('bob@test.eigen.is');
    await type(input('subject'), 'Lunch');
    for (const role of ['dialog', 'alertdialog']) {
        const dialog = document.createElement('div');
        dialog.setAttribute('role', role);
        await act(async () => document.body.append(dialog));
        await pressModEnter();
        expect(sendDraft).not.toHaveBeenCalled();
        await act(async () => dialog.remove());
    }

    await pressModEnter();
    expect(sendDraft).toHaveBeenCalledTimes(1);
});

// Prevented, so no Enter ever submits the form, which would send. Safari sends the Enter that finishes a Japanese word
// after the composition, with only its keyCode to tell.
test('Enter in Subject goes on to the message, one that finishes a word stays, and neither sends', async () => {
    const sendDraft = await openNewMail('bob@test.eigen.is');
    await type(input('subject'), 'Lunch');
    const enter = (init: KeyboardEventInit = {}) => {
        const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });
        input('subject').dispatchEvent(event);
        return { prevented: event.defaultPrevented, focus: document.activeElement?.id };
    };
    input('subject').focus();
    for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
        expect(enter(ime)).toEqual({ prevented: true, focus: 'subject' });
    }
    expect(enter()).toMatchObject({ prevented: true });
    expect(document.activeElement?.closest('.ProseMirror')).not.toBeNull();
    expect(sendDraft).not.toHaveBeenCalled();
});

const planReference: AttachmentReference = {
    type: 'reference',
    ownerId: 'u1',
    mountId: 'default',
    id: 'plan',
    name: 'Plan.eigendoc',
    driveType: 'doc',
    mimeType: 'application/eigendoc',
};

// A draft that links a plan to the recipients, whose access check answers each as given. Resolves once Send was pressed.
async function sendPlanTo(
    recipients: readonly { email: string; ref: string | null; hasReadAccess: boolean }[],
    {
        name = 'Plan.eigendoc',
        canShare = true,
        status = 200,
        to = recipients.map((r) => r.email).join(', '),
        bcc = '',
    } = {},
    onAutoSave: ComponentProps<typeof EmailDraft>['onAutoSave'] = async () => savedForward,
) {
    const sendDraft = mock(async () => {});
    network = async (url) => {
        if (!url.includes('/access-check')) throw new TypeError(`no route for ${url}`);
        if (status !== 200) return new Response('', { status });
        return Response.json({
            name,
            canShare,
            recipients: recipients.map((r) => ({ ...r, needsGuestAdmission: r.ref !== null && !r.hasReadAccess })),
        });
    };
    try {
        await renderUnderRoute(
            createElement(EmailDraft, {
                email: null,
                prefillDraft: {
                    to: { value: [], text: to },
                    bcc: { value: [], text: bcc },
                    subject: 'Plan',
                    html: '<p>See the plan</p>',
                    text: 'See the plan',
                    driveReferences: [planReference],
                },
                sendDraft,
                onAutoSave,
                isSending: false,
                onPreparingSendChange: () => {},
                onAttachingChange: () => {},
                filePickerOpen: false,
                onFilePickerOpenChange: () => {},
            }),
        );
        await send();
    } finally {
        network = async () => {
            throw new TypeError('A component test has no network');
        };
    }
    return sendDraft;
}

test('a recipient on this server with no account is named in the share question and gets no access', async () => {
    await sendPlanTo([
        { email: 'jan@other.org', ref: 'jan@other.org', hasReadAccess: false },
        { email: 'new@test.eigen.is', ref: null, hasReadAccess: false },
    ]);
    const dialog = document.querySelector('[role="dialog"]')?.textContent ?? '';
    expect(dialog).toContain('Give jan@other.org access to:');
    expect(dialog).toContain('No account with new@test.eigen.is yet, so it gets no access');
    expect(dialog).not.toContain('Give new@test.eigen.is');
});

test("the share question names a linked document as the server does, not as the draft's writer did", async () => {
    const outsider = [{ email: 'jan@other.org', ref: 'jan@other.org', hasReadAccess: false }];
    for (const canShare of [true, false]) {
        await sendPlanTo(outsider, { name: 'Salaries.eigendoc', canShare });
        const dialog = document.querySelector('[role="dialog"]')?.textContent ?? '';
        expect(dialog).toContain(canShare ? 'access to:Salaries' : "You can't share Salaries.");
        expect(dialog).not.toContain('Plan');
        await unmount();
    }
});

// Such as a colleague's private document, linked in a draft of their team's mailbox.
test('a linked document the sender cannot open is named before the mail goes out', async () => {
    const outsider = [{ email: 'jan@other.org', ref: 'jan@other.org', hasReadAccess: false }];
    const sendDraft = await sendPlanTo(outsider, { status: 403 });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
        "You can't open Plan, so you can't share it. Recipients can request access.",
    );
    expect(sendDraft).not.toHaveBeenCalled();
});

test('a linked document that is gone holds no mail back', async () => {
    const outsider = [{ email: 'jan@other.org', ref: 'jan@other.org', hasReadAccess: false }];
    const sendDraft = await sendPlanTo(outsider, { status: 404 });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(sendDraft).toHaveBeenCalledTimes(1);
});

// The draft holds the address as typed, and the server answers with the one spelling it knows.
test('a Bcc recipient typed in xn-- is never listed as getting access', async () => {
    await sendPlanTo(
        [
            { email: 'jan@other.org', ref: 'jan@other.org', hasReadAccess: false },
            { email: 'zoe@münchen.de', ref: 'zoe@münchen.de', hasReadAccess: false },
        ],
        { to: 'jan@other.org', bcc: 'zoe@xn--mnchen-3ya.de' },
    );
    const dialog = document.querySelector('[role="dialog"]')?.textContent ?? '';
    expect(dialog).toContain('Give jan@other.org access to:');
    expect(dialog).toContain('Bcc recipients are not granted access');
    expect(dialog).not.toContain('zoe@');
});

// As the server answers for a document anyone with its link reads.
test('a recipient with no account who can read already sends without a question', async () => {
    const sendDraft = await sendPlanTo([{ email: 'new@test.eigen.is', ref: null, hasReadAccess: true }]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(sendDraft).toHaveBeenCalledTimes(1);
});

const pasteFile = async (target: Element | null, name: string) => {
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.assign(paste, { clipboardData: { files: [new File(['x'], name)], types: ['Files'] } });
    await act(async () => void target?.dispatchEvent(paste));
};

// The share question is about the mail as Send found it, with every file in it.
test('a file pasted on the share question is left alone, and the mail goes out as the one save before it left it', async () => {
    const saves: (string[] | undefined)[] = [];
    const sendDraft = await sendPlanTo(
        [{ email: 'jan@other.org', ref: 'jan@other.org', hasReadAccess: false }],
        {},
        async (_draft, options) => {
            saves.push(options?.tempAttachmentIds);
            return savedForward;
        },
    );
    const savesBefore = saves.length;
    fetched.length = 0;
    await pasteFile(document.querySelector('[role="dialog"]'), 'late.pdf');
    expect(fetched).toEqual([]);

    const share = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Share & send');
    await act(async () => share?.click());

    expect(saves).toHaveLength(savesBefore);
    expect(sendDraft).toHaveBeenCalledTimes(1);
});

const drivePdf = drivePath({ name: 'menu.pdf', mimeType: 'application/pdf' });

// Its chip shows only once the file has arrived, so a Send before that would leave it out.
describe('a file still on its way to the draft', () => {
    async function openWithHeldTransfer(from: 'upload' | 'Drive' | 'forward') {
        const transfer = Promise.withResolvers<Response>();
        network = () => transfer.promise.then((response) => response.clone());
        const tempIds: string[] = [];
        const sendDraft = mock(async (_draft: NewDraft, _options: SendDraftOptions) => {});
        await renderUnderRoute(
            createElement(EmailDraft, {
                email: null,
                to: from === 'forward' ? undefined : 'bob@test.eigen.is',
                prefillDraft:
                    from === 'forward'
                        ? {
                              to: { value: [], text: 'bob@test.eigen.is' },
                              subject: 'FW: Lunch',
                              html: '',
                              text: 'quoted',
                          }
                        : undefined,
                initialDriveAttachments: from === 'Drive' ? [drivePdf] : undefined,
                forwardedParts: from === 'forward' ? [part] : undefined,
                sendDraft,
                onAutoSave: async (_draft, options) => {
                    tempIds.push(...(options?.tempAttachmentIds ?? []));
                    return { ...savedForward, attachments: tempIds.length > 0 ? savedForward.attachments : [] };
                },
                isSending: false,
                onPreparingSendChange: () => {},
                onAttachingChange: () => {},
                filePickerOpen: false,
                onFilePickerOpenChange: () => {},
            }),
        );
        await type(input('subject'), 'Lunch');
        if (from === 'upload') await pasteFile(input('subject'), 'menu.pdf');
        return { transfer, sendDraft, tempIds };
    }
    const attaching = () => document.querySelector('[role="status"]')?.textContent?.includes('Attaching') === true;
    const settled = async () => {
        await waitUntil(() => !attaching(), 'the transfer to end');
        await send();
    };
    afterEach(() => {
        network = async () => {
            throw new TypeError('A component test has no network');
        };
    });

    test.each(['upload', 'Drive', 'forward'] as const)('holds Send back: %s', async (from) => {
        const { transfer, sendDraft, tempIds } = await openWithHeldTransfer(from);
        expect(attaching()).toBe(true);
        await send();
        await pressModEnter();
        expect(sendDraft).not.toHaveBeenCalled();

        const staged = { tempId: 't1', filename: 'menu.pdf', size: 10, contentType: 'application/pdf' };
        await act(async () => transfer.resolve(Response.json(staged)));
        await settled();
        expect(sendDraft).toHaveBeenCalledTimes(1);
        // A forwarded part alone is no edit, but the subject typed above is.
        expect(tempIds).toEqual(['t1']);
        expect(sendDraft.mock.calls[0][1].keepAttachments).toEqual([{ filename: 'menu.pdf', size: 10 }]);
    });

    test.each(['upload', 'Drive', 'forward'] as const)('frees Send when it fails: %s', async (from) => {
        const { transfer, sendDraft } = await openWithHeldTransfer(from);
        await act(async () => transfer.resolve(new Response('Upload too large', { status: 413 })));
        await settled();
        expect(sendDraft).toHaveBeenCalledTimes(1);
    });
});

// The server refuses such a send, as a colleague can take a file off a team's draft while it is open here.
describe('a draft that lost a file its composer shows', () => {
    const plan = { email: 'jan@other.org', ref: 'jan@other.org', hasReadAccess: false };

    async function openDraft(driveReferences: EmailDraftType['driveReferences'] = []) {
        const sends: SendDraftOptions['keepAttachments'][] = [];
        const saves: NewDraft[] = [];
        await renderUnderRoute(
            createElement(EmailDraft, {
                email: {
                    ...savedForward,
                    to: { value: [], text: driveReferences.length > 0 ? plan.email : 'bob@test.eigen.is' },
                    driveReferences,
                },
                sendDraft: async (_draft, options) => {
                    sends.push(options.keepAttachments);
                    if (!options.keepAttachments?.length) return;
                    const error = new AppError({
                        status: 412,
                        error: { status: 412, value: 'No longer has menu.pdf' },
                    });
                    onMutationError(error);
                    throw error;
                },
                onAutoSave: async (draft) => {
                    saves.push(draft);
                    return { ...savedForward, attachments: [] };
                },
                isSending: false,
                onPreparingSendChange: () => {},
                onAttachingChange: () => {},
                filePickerOpen: false,
                onFilePickerOpenChange: () => {},
            }),
        );
        return { sends, saves };
    }
    const menu = [{ filename: 'menu.pdf', size: 10 }];
    const showsMenu = () => document.body.textContent?.includes('menu.pdf') === true;

    test('keeps the composer and its text, takes the chip off, and the next Send goes', async () => {
        const { sends, saves } = await openDraft();
        expect(showsMenu()).toBe(true);
        await send();
        expect(sends).toEqual([menu]);
        expect(showsMenu()).toBe(false);
        expect(input('subject').value).toBe('FW: Lunch');
        expect(saves.map((draft) => draft.text)).toEqual(['quoted']);
        await send();
        expect(sends).toEqual([menu, []]);
    });

    test("is refused too when the send's own save is what takes the chip off", async () => {
        const { sends } = await openDraft();
        await type(input('subject'), 'Edited');
        await send();
        expect(sends).toEqual([menu]);
        expect(input('subject').value).toBe('Edited');
        await send();
        expect(sends).toEqual([menu, []]);
    });

    test('closes the share question, so the sender sees what is left', async () => {
        network = async () =>
            Response.json({
                name: 'Plan.eigendoc',
                canShare: true,
                recipients: [{ ...plan, needsGuestAdmission: true }],
            });
        const { sends } = await openDraft([planReference]);
        await send();
        const share = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Share & send');
        await act(async () => share?.click());
        expect(sends).toEqual([menu]);
        expect(document.querySelector('[role="dialog"]')).toBeNull();
        expect(showsMenu()).toBe(false);
    });
});

test("a running send keeps Send's label beside a spinner and ignores another click", async () => {
    const submitted = mock((event: Event) => event.preventDefault());
    const form = document.createElement('form');
    form.id = 'draft-form';
    form.addEventListener('submit', submitted);
    document.body.append(form);
    ({ unmount } = await renderInDocument(
        createElement(EmailDraftToolbar, {
            onDelete: () => {},
            onAttach: () => {},
            isSending: true,
            isAttaching: false,
            hasId: false,
        }),
    ));
    // A pending button's spinner comes before its label.
    const sendButton = [...document.querySelectorAll('button')].find((b) => b.lastChild?.textContent === 'Send');
    expect(sendButton?.getAttribute('aria-busy')).toBe('true');
    await act(async () => sendButton?.click());
    expect(submitted).not.toHaveBeenCalled();
    form.remove();
});

describe('the From of a team mailbox', () => {
    const desk: MailAccount = {
        ownerId: 'team_desk',
        name: 'Desk',
        address: 'support@test.eigen.is',
        aliases: ['press@test.eigen.is', 'privacy@test.eigen.is'],
    };
    let changeAccount = (_account: MailAccount) => {};

    // The account can change under an open composer, as when an admin removes an alias.
    function Account({ initial, children }: { initial: MailAccount; children: ReactNode }) {
        const [account, setAccount] = useState(initial);
        changeAccount = (next) => setAccount(next);
        return createElement(MailAccountProvider, { account, children });
    }

    async function openTeamMail(account: MailAccount) {
        const sendDraft = mock(async (_draft: NewDraft, _options: SendDraftOptions) => {});
        await renderUnderRoute(
            createElement(Account, {
                initial: account,
                children: createElement(EmailDraft, {
                    email: null,
                    to: 'editor@paper.example',
                    sendDraft,
                    onAutoSave: async () => savedForward,
                    isSending: false,
                    onPreparingSendChange: () => {},
                    onAttachingChange: () => {},
                    filePickerOpen: false,
                    onFilePickerOpenChange: () => {},
                }),
            }),
        );
        await type(input('subject'), 'Hello');
        return sendDraft;
    }

    const press = (element: Element | null | undefined) =>
        act(async () => {
            if (!element) throw new Error('nothing to press');
            element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
            element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
            element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    const fromField = () => document.getElementById('from');
    const options = () => [...document.querySelectorAll('[role="option"]')];
    async function choose(label: string) {
        await press(fromField());
        await press(options().find((o) => o.textContent === label));
        // A closed select gives its focus back on the next timer, which would take it from what the test does next.
        await act(() => new Promise<void>((resolve) => setTimeout(resolve)));
    }
    const sentFrom = (sendDraft: Awaited<ReturnType<typeof openTeamMail>>) =>
        sendDraft.mock.calls.map(([draft]) => draft.from?.value[0]?.address);

    test('without aliases shows its one address, with nothing to pick', async () => {
        await openTeamMail({ ...desk, aliases: [] });
        expect(input('from').value).toBe('Desk <support@test.eigen.is>');
        expect(input('from').disabled).toBe(true);
    });

    test('with aliases starts on the main address and lists it first, then each alias', async () => {
        await openTeamMail(desk);
        expect(fromField()?.textContent).toBe('Desk <support@test.eigen.is>');
        await press(fromField());
        expect(options().map((o) => o.textContent)).toEqual([
            'Desk <support@test.eigen.is>',
            'Desk <press@test.eigen.is>',
            'Desk <privacy@test.eigen.is>',
        ]);
    });

    test('sends from the alias picked', async () => {
        const sendDraft = await openTeamMail(desk);
        await choose('Desk <press@test.eigen.is>');
        await send();
        expect(sentFrom(sendDraft)).toEqual(['press@test.eigen.is']);
    });

    test('Cmd+Enter in the open list of addresses picks nothing and sends nothing', async () => {
        const sendDraft = await openTeamMail(desk);
        await press(fromField());
        const alias = options().find((o) => o.textContent === 'Desk <press@test.eigen.is>');
        await pressModEnter(alias);
        expect(sendDraft).not.toHaveBeenCalled();
        expect(fromField()?.textContent).toBe('Desk <support@test.eigen.is>');
        await press(alias);
        await act(() => new Promise<void>((resolve) => setTimeout(resolve)));
        await pressModEnter();
        expect(sentFrom(sendDraft)).toEqual(['press@test.eigen.is']);
    });

    test('keeps showing an alias removed while the draft is open, which can no longer be picked', async () => {
        const sendDraft = await openTeamMail(desk);
        await choose('Desk <press@test.eigen.is>');
        await act(async () => changeAccount({ ...desk, aliases: ['privacy@test.eigen.is'] }));

        expect(fromField()?.textContent).toBe('Desk <press@test.eigen.is>');
        await press(fromField());
        const gone = options().find((o) => o.textContent === 'Desk <press@test.eigen.is>');
        expect(gone?.getAttribute('aria-disabled')).toBe('true');
        await press(gone);
        await act(() => new Promise<void>((resolve) => setTimeout(resolve)));
        await send();
        expect(sentFrom(sendDraft)).toEqual(['press@test.eigen.is']);
    });
});

test('a reply opens with the caret above the quote, and Enter in the quote makes room for an answer', async () => {
    await renderUnderRoute(
        createElement(EmailDraft, {
            email: null,
            prefillDraft: {
                subject: 'RE: Lunch',
                html: '<p>Bob wrote:</p><blockquote><p>Soup?<br>Bread?</p></blockquote>',
                repliedToId: 'm1',
            },
            sendDraft: async () => {},
            onAutoSave: async () => savedForward,
            isSending: false,
            onPreparingSendChange: () => {},
            onAttachingChange: () => {},
            filePickerOpen: false,
            onFilePickerOpenChange: () => {},
        }),
    );
    const body: (HTMLElement & { editor?: Editor }) | null = document.querySelector('.ProseMirror');
    const editor = body?.editor;
    if (!editor) throw new Error('no editor');
    expect(document.activeElement === body).toBe(true);
    await act(async () => void editor.commands.insertContent('Hi Bob'));
    const question = document.querySelector('blockquote p')?.firstChild;
    if (!question) throw new Error('no quote');
    await act(async () => {
        editor.commands.setTextSelection(editor.view.posAtDOM(question, 'Soup?'.length));
        body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        editor.commands.insertContent('Yes');
    });
    expect(editor.getHTML()).toStartWith(
        '<p>Hi Bob</p><p>Bob wrote:</p><blockquote><p>Soup?</p></blockquote><p>Yes</p><blockquote><p>Bread?</p></blockquote>',
    );
});
