import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { getMailAttachmentUrl } from '@workspace/lib/api';
import { fileActionsFor } from '@workspace/lib/file-actions';
import { subjectFromMailAttachment } from '@workspace/lib/file-subject';
import { waitUntil } from '@workspace/lib/test/wait-until';
import { DRIVE_MIME_FOLDER } from '@workspace/lib/types/drive';
import type { FileActionId, FileSubject } from '@workspace/lib/types/file-subject';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

// The ids of the documents opened, each of which leaves the page in a browser.
const opened: string[] = [];
const realApi = { ...(await import('@workspace/lib/api')) };
mock.module('@workspace/lib/api', () => ({ ...realApi, openDocument: (path: { id: string }) => opened.push(path.id) }));

// What the server says a convert left out, the converts it was asked for, and what holds its answer.
let summary: string | null = null;
let converts = 0;
let held: Promise<void> | undefined;
const root = drivePath({ id: 'root', name: 'Drive', mimeType: DRIVE_MIME_FOLDER, type: 'folder' });
beforeEach(() => {
    opened.length = 0;
    summary = null;
    converts = 0;
    held = undefined;
    globalThis.fetch = Object.assign(
        async (input: string | URL | Request) => {
            const url = input instanceof Request ? input.url : String(input);
            if (url.includes('/convert/')) {
                converts += 1;
                await held;
                const path = drivePath({ id: `converted-${url.split('/').at(-3)}`, name: 'Made', mimeType: 'made' });
                return Response.json({ path, summary });
            }
            if (url.endsWith('/save-to-drive'))
                return Response.json([drivePath({ id: 'saved', name: 'a.xlsx', mimeType: 'xlsx', parentId: 'root' })]);
            return Response.json(url.endsWith('/default/root') ? root : []);
        },
        { preconnect: () => {} },
    );
});

type ImportCall = { ownerId: string; calendarId: string; url?: string };

const calls: { imported: ImportCall[] } = { imported: [] };
const calendars = [{ id: 'cal-home', name: 'Home', color: '#222222', isDefault: true }];

const realCalendarModule = await import('@workspace/lib/calendar');
mock.module('@workspace/lib/calendar', () => ({
    ...realCalendarModule,
    useCalendars: () => ({ data: calendars, isError: false, refetch: () => {} }),
    useSharedCalendars: () => ({ data: [] }),
    useImportToCalendar: () => ({
        importToCalendar: async (source: { url?: string }, target: { ownerId: string; calendarId: string }) => {
            calls.imported.push({ ownerId: target.ownerId, calendarId: target.calendarId, url: source.url });
        },
    }),
}));

// One object, not a fresh literal per call: the save picker's defaults effect takes `user` as a dep.
const session = { user: { id: 'owner-1' } };
const realAuth = await import('@workspace/lib/auth');
mock.module('@workspace/lib/auth', () => ({
    ...realAuth,
    useAuth: () => session,
    useIsGuest: () => false,
}));

const { act, createElement, useState } = await import('react');
const { PreviewContext } = await import('../../../components/preview-provider/preview-context');
const { useFileActionRunner } = await import('../../../components/file-actions/use-file-action-runner');

const subject = subjectFromMailAttachment('owner-1', 'message-1', 0, {
    contentType: 'text/calendar; method=REQUEST',
    filename: 'Autumn market.ics',
    size: 2048,
});

const preview = { openPreview: () => {}, updatePreview: () => {}, closePreview: () => {}, isPreviewOpen: false };

type HostProps = { subject: FileSubject; action: FileActionId; onDropSubject: (drop: () => void) => void };

// A chip host in miniature: its subject is state, and running the row is what a menu click does.
function Host({ subject, action, onDropSubject }: HostProps) {
    const [held, setHeld] = useState<FileSubject | null>(subject);
    const runner = useFileActionRunner(held);
    onDropSubject(() => setHeld(null));
    const row = fileActionsFor(subject).find(({ id }) => id === action);
    return createElement(
        'div',
        null,
        createElement('button', { type: 'button', onClick: () => row && runner.run(row) }, 'Run the row'),
        runner.dialogs,
    );
}

async function mount(subject: FileSubject, action: FileActionId) {
    calls.imported = [];
    let drop = () => {};
    const onDropSubject = (next: () => void) => {
        drop = next;
    };
    await renderInDocument(
        createElement(
            PreviewContext.Provider,
            { value: preview },
            createElement(Host, { subject, action, onDropSubject }),
        ),
    );

    const button = (label: string) =>
        [...document.querySelectorAll('button')].find((el) => el.textContent?.trim() === label && !el.disabled);
    const click = async (label: string) => {
        await waitUntil(() => button(label) !== undefined, `the "${label}" button`);
        const target = button(label);
        if (!target) throw new Error(`the "${label}" button went away`);
        await act(async () => {
            target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    };
    // What the open dialog says, its title first, or null with none open.
    const dialog = () => {
        const open = document.querySelector('[role="dialog"]');
        return open && [open.querySelector('h2')?.textContent, open.querySelector('p')?.textContent];
    };
    const shows = (title: string) => waitUntil(() => dialog()?.[0] === title, `the "${title}" dialog`);
    return { click, dialog, shows, dropSubject: () => act(async () => drop()) };
}

test('the calendar picker imports the subject its row was run for, not the host’s current one', async () => {
    const { click, dropSubject } = await mount(subject, 'import-calendar');
    await click('Run the row');
    // The menu closes as the row is chosen, which nulls the host's subject.
    await dropSubject();

    await click('Import');
    expect(calls.imported).toEqual([
        {
            ownerId: 'owner-1',
            calendarId: 'cal-home',
            url: getMailAttachmentUrl('owner-1', 'message-1', 0, 'Autumn market.ics'),
        },
    ]);
});

describe('a convert', () => {
    const SUMMARY = "7 formula results are saved values and won't update.";
    const fileOf = (name: string): FileSubject => ({
        drive: drivePath({ id: 'file-1', name, mimeType: 'application/octet-stream', parentId: 'folder-1' }),
    });

    test('of a file that lost nothing opens the document at once', async () => {
        const { click, dialog } = await mount(fileOf('budget.xlsx'), 'convert-to-sheet');
        await click('Run the row');
        await waitUntil(() => opened.length > 0, 'the document to open');
        expect(opened).toEqual(['converted-file-1']);
        await waitUntil(() => dialog() === null, 'the progress box to close');
    });

    test.each([
        ['budget.xlsx', 'convert-to-sheet', 'Converted to sheet'],
        ['report.docx', 'convert-to-document', 'Converted to document'],
        ['pitch.pptx', 'convert-to-slides', 'Converted to slides'],
    ] as const)('of %s says what it left out before the document opens', async (name, action, title) => {
        summary = SUMMARY;
        const { click, dialog, shows } = await mount(fileOf(name), action);
        await click('Run the row');
        await shows(title);
        expect(dialog()).toEqual([title, SUMMARY]);
        expect(opened).toEqual([]);
        await click('Open');
        expect(opened).toEqual(['converted-file-1']);
    });

    test('whose message is closed leaves the document unopened', async () => {
        summary = SUMMARY;
        const { click, dialog, shows } = await mount(fileOf('budget.xlsx'), 'convert-to-sheet');
        await click('Run the row');
        await shows('Converted to sheet');
        await click('Close');
        expect(dialog()).toBeNull();
        expect(opened).toEqual([]);
    });

    // The command palette opens over the progress box, so its rows can still be run.
    test('is not started again while it runs, and still says what it left out', async () => {
        summary = SUMMARY;
        const answer = Promise.withResolvers<void>();
        held = answer.promise;
        const { click, dialog, shows } = await mount(fileOf('budget.xlsx'), 'convert-to-sheet');
        await click('Run the row');
        await shows('Converting to sheet');
        await click('Run the row');
        answer.resolve();
        await shows('Converted to sheet');
        expect(dialog()).toEqual(['Converted to sheet', SUMMARY]);
        expect(converts).toBe(1);
    });

    test('of an attachment saves it to Drive first and says what it left out too', async () => {
        summary = SUMMARY;
        const attachment = subjectFromMailAttachment('owner-1', 'message-1', 0, {
            contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            filename: 'budget.xlsx',
            size: 2048,
        });
        const { click, dialog, shows } = await mount(attachment, 'convert-to-sheet');
        await click('Run the row');
        await click('Save and convert');
        await shows('Converted to sheet');
        expect(dialog()).toEqual(['Converted to sheet', SUMMARY]);
        await click('Open');
        expect(opened).toEqual(['converted-saved']);
    });
});
