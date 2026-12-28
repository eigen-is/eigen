// "Upload from device" clicks a hidden input that lives next to the dialog, not inside its portal. What is
// pinned here is that the picker stays open until a file is actually chosen: closing it on the click unmounts
// that input wherever a caller renders the picker conditionally (the calendar sidebar does), and the native
// chooser then never opens. A picker of several files takes several from both places.
import { expect, mock, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';

installHappyDom();

const realDrive = await import('@workspace/lib/drive');
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    useDriveViewPreferences: () => ({ sortKey: 'name', sortDir: 'asc' }),
}));
const session = { user: { id: 'owner-1' } };
const realAuth = await import('@workspace/lib/auth');
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session }));
// Marks files in the list of Drive's files, which only a picker of several listens to.
let markInDrive: ((paths: DrivePath[]) => void) | undefined;
mock.module('../../../components/drive/drive-browser', () => ({
    DriveBrowser: ({ onSelectionChange }: { onSelectionChange?: (paths: DrivePath[]) => void }) => {
        markInDrive = onSelectionChange;
        return null;
    },
}));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { DrivePickerWithUpload } = await import('../../../components/drive/drive-picker-with-upload');

async function open(multiSelect?: boolean) {
    const picked: File[][] = [];
    const pickedInDrive: string[][] = [];
    const opened: boolean[] = [];
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
        root.render(
            createElement(DrivePickerWithUpload, {
                open: true,
                onOpenChange: (next: boolean) => opened.push(next),
                title: 'Import events',
                accept: 'text/calendar',
                multiSelect,
                onPickFromDrive: (paths: DrivePath[]) => pickedInDrive.push(paths.map((path) => path.name)),
                onPickFromDevice: (files: File[]) => picked.push(files),
            }),
        );
    });

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const clicks = { count: 0 };
    input.addEventListener('click', () => {
        clicks.count += 1;
    });

    // Radix portals the dialog to the body.
    const dialog = () => [...document.querySelectorAll('[role="dialog"]')].at(-1) as HTMLElement;
    const clickButton = async (label: string) => {
        const button = [...dialog().querySelectorAll('button')].find((el) => el.textContent?.trim() === label);
        if (!button) throw new Error(`no ${label} button; saw ${dialog().textContent}`);
        await act(async () => {
            button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        });
    };
    const clickUpload = () => clickButton('Upload from device');
    const chooseFiles = async (...files: File[]) => {
        Object.defineProperty(input, 'files', { configurable: true, value: files });
        await act(async () => {
            input.dispatchEvent(new Event('change', { bubbles: true }));
        });
    };
    const cleanup = async () => {
        await act(async () => root.unmount());
        container.remove();
    };
    return { chooseFiles, cleanup, clickButton, clicks, clickUpload, input, opened, picked, pickedInDrive };
}

test('the upload button clicks the hidden input and leaves the picker open', async () => {
    const { cleanup, clicks, clickUpload, opened } = await open();

    await clickUpload();
    expect(clicks.count).toBe(1);
    expect(opened).toEqual([]);
    await cleanup();
});

test('a chosen file reaches the caller and closes the picker', async () => {
    const { chooseFiles, cleanup, clickUpload, opened, picked } = await open();

    await clickUpload();
    await chooseFiles(new File(['BEGIN:VCALENDAR'], 'Autumn market.ics', { type: 'text/calendar' }));
    expect(picked.map((files) => files.map((file) => file.name))).toEqual([['Autumn market.ics']]);
    expect(opened).toEqual([false]);
    await cleanup();
});

test('a picker of several files takes several from Drive and from the device, and any other takes one', async () => {
    const several = await open(true);
    const inDrive = ['three.ics', 'four.ics'].map((name) => drivePath({ name, mimeType: 'text/calendar' }));
    await act(async () => markInDrive?.(inDrive));
    await several.clickButton('Select (2)');
    expect(several.pickedInDrive).toEqual([['three.ics', 'four.ics']]);
    expect(several.input.multiple).toBe(true);
    await several.chooseFiles(new File(['1'], 'one.ics'), new File(['2'], 'two.ics'));
    expect(several.picked.map((files) => files.map((file) => file.name))).toEqual([['one.ics', 'two.ics']]);
    await several.cleanup();

    const one = await open();
    expect(markInDrive).toBeUndefined();
    expect(one.input.multiple).toBe(false);
    await one.cleanup();
});
