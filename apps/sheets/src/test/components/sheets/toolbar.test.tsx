// The File menu hands the focus back to the cell editor as it closes, as the workbook's own menus do, so the next key
// acts on the grid, and it has Import, which the File menu offers where the person may write. The workbook's refocus handler and the
// File menu render as probes, since they are tested where they live.
import { afterAll, expect, mock, test } from 'bun:test';
import { DRIVE_MIME_SHEETS } from '@workspace/lib/types/drive';
import { drivePath } from '@workspace/ui/test/drive-path';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const refocusCellEditor = () => {};
const seen: { onCloseAutoFocus?: unknown; onImport?: unknown; canWrite?: unknown } = {};

// Copies, because mock.module rewrites a loaded module's exports in place.
const realSheet = { ...(await import('@workspace/sheet')) };
const realUi = { ...(await import('@workspace/ui/components/layout/toolbar')) };
const realDrive = { ...(await import('@workspace/ui/components/drive')) };
const Nothing = () => null;
mock.module('@workspace/sheet', () => ({ ...realSheet, useCellEditorRefocus: () => refocusCellEditor }));
mock.module('@workspace/ui/components/layout/toolbar', () => ({
    ...realUi,
    FileMenu: (props: { onCloseAutoFocus?: unknown; onImport?: unknown; canWrite?: unknown }) => {
        seen.onCloseAutoFocus = props.onCloseAutoFocus;
        seen.onImport = props.onImport;
        seen.canWrite = props.canWrite;
        return null;
    },
}));
mock.module('@workspace/ui/components/drive', () => ({
    ...realDrive,
    DocumentImportPicker: Nothing,
    ExportProgressDialog: Nothing,
    useDocumentExport: () => ({ exportPath: () => {}, isExporting: false }),
}));
afterAll(() => {
    mock.module('@workspace/sheet', () => realSheet);
    mock.module('@workspace/ui/components/layout/toolbar', () => realUi);
    mock.module('@workspace/ui/components/drive', () => realDrive);
});

const { createElement } = await import('react');
const { ToolbarLeftItems } = await import('../../../components/sheets/toolbar');

const renderToolbar = (canWrite: boolean) =>
    renderInDocument(
        createElement(ToolbarLeftItems, {
            path: drivePath({ name: 'Budget', mimeType: DRIVE_MIME_SHEETS }),
            canWrite,
            onAccessDialogOpen: () => {},
        }),
    );

test('the File menu returns the focus to the cell editor as it closes', async () => {
    const { unmount } = await renderToolbar(true);
    expect(seen.onCloseAutoFocus).toBe(refocusCellEditor);
    await unmount();
});

// An import replaces the workbook or adds to it, so the File menu hides it from a viewer by the access it is handed.
test('the File menu has Import and the access that gates it', async () => {
    for (const canWrite of [false, true]) {
        const { unmount } = await renderToolbar(canWrite);
        expect(seen.onImport).toBeFunction();
        expect(seen.canWrite).toBe(canWrite);
        await unmount();
    }
});
