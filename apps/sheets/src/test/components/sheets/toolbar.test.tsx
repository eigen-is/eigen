// The File menu hands the focus back to the cell editor as it closes, as the workbook's own menus do, so the next key
// acts on the grid, and it offers Import only where the grid allows an edit. The workbook's refocus handler and the
// File menu render as probes, since they are tested where they live.
import { afterAll, expect, mock, test } from 'bun:test';
import { DRIVE_MIME_SHEETS } from '@workspace/lib/types/drive';
import { drivePath } from '@workspace/ui/test/drive-path';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const refocusCellEditor = () => {};
const seen: { onCloseAutoFocus?: unknown; onImport?: unknown } = {};

// Copies, because mock.module rewrites a loaded module's exports in place.
const realSheet = { ...(await import('@workspace/sheet')) };
const realUi = { ...(await import('@workspace/ui/components/layout/toolbar')) };
const realDrive = { ...(await import('@workspace/ui/components/drive')) };
const Nothing = () => null;
mock.module('@workspace/sheet', () => ({ ...realSheet, useCellEditorRefocus: () => refocusCellEditor }));
mock.module('@workspace/ui/components/layout/toolbar', () => ({
    ...realUi,
    FileMenu: ({ onCloseAutoFocus, onImport }: { onCloseAutoFocus?: unknown; onImport?: unknown }) => {
        seen.onCloseAutoFocus = onCloseAutoFocus;
        seen.onImport = onImport;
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

const renderToolbar = (allowEdit: boolean) =>
    renderInDocument(
        createElement(ToolbarLeftItems, {
            path: drivePath({ name: 'Budget', mimeType: DRIVE_MIME_SHEETS }),
            canWrite: true,
            allowEdit,
            onAccessDialogOpen: () => {},
        }),
    );

test('the File menu returns the focus to the cell editor as it closes', async () => {
    const { unmount } = await renderToolbar(true);
    expect(seen.onCloseAutoFocus).toBe(refocusCellEditor);
    await unmount();
});

// An import replaces the workbook or adds to it, so a read-only grid has no Import, even with Drive write access.
test('the File menu offers Import only while the grid allows an edit', async () => {
    const readOnly = await renderToolbar(false);
    expect(seen.onImport).toBeUndefined();
    await readOnly.unmount();
    const editable = await renderToolbar(true);
    expect(seen.onImport).toBeFunction();
    await editable.unmount();
});
