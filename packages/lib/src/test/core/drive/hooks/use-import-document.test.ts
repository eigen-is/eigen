// What a pptx left out reaches the user as one toast from the import hook, whichever way the file came in; an import
// that lost nothing says nothing.
import { beforeEach, describe, expect, test } from 'bun:test';
import type { DocumentImportOptions, ImportResult } from '@workspace/lib/types/drive-convert';
import { renderHook } from '../../../render-hook';
import {
    fetchCalls,
    hasKey,
    installTransferHarness,
    OWNER,
    served,
    toasts,
    trackingClient,
} from '../../../transfer-harness';

installTransferHarness();

const SUMMARY = '1 table was not imported.';
const INSERT: DocumentImportOptions = { mode: 'insert', afterFrameId: 'fr 1' };

async function importFrom(
    source: 'device' | 'drive',
    result: ImportResult | { summary: unknown } | { message: string },
    status = 200,
    fileName = 'a.pptx',
): Promise<{ toasts: string[]; invalidated: readonly unknown[][] }> {
    const { act } = await import('react');
    const { useImportDocument, useImportFromDrive } = await import('../../../../core/drive/hooks/use-import-document');
    served.importResponse = result;
    served.status = status;
    const { queryClient, invalidated } = trackingClient();
    const { latest, unmount } = await renderHook(
        () => ({ device: useImportDocument(OWNER, 'm1'), drive: useImportFromDrive(OWNER, 'm1') }),
        queryClient,
    );
    await act(async () => {
        // A failed mutation has toasted its error by the time it rejects, which is what a test reads.
        const done =
            source === 'device'
                ? latest.device.mutateAsync({
                      pathId: 'deck',
                      file: new File(['x'], fileName),
                      target: 'eigenslides',
                      options: INSERT,
                  })
                : latest.drive.mutateAsync({
                      pathId: 'deck',
                      sourceOwnerId: OWNER,
                      sourceMountId: 'm1',
                      sourcePathId: 'pptx',
                      options: INSERT,
                  });
        await done.catch(() => {});
    });
    await unmount();
    return { toasts: [...toasts], invalidated };
}

describe('Import… of a pptx', () => {
    beforeEach(() => {
        toasts.length = 0;
    });

    test('a file from the device toasts its summary', async () => {
        expect((await importFrom('device', { success: true, summary: SUMMARY })).toasts).toEqual([`info: ${SUMMARY}`]);
    });

    test('a file from Drive toasts its summary', async () => {
        expect((await importFrom('drive', { success: true, summary: SUMMARY })).toasts).toEqual([`info: ${SUMMARY}`]);
    });

    test('an import that lost nothing toasts nothing', async () => {
        expect((await importFrom('device', { success: true, summary: null })).toasts).toEqual([]);
    });

    test('a body that is no import result is an error, never a summary', async () => {
        expect((await importFrom('device', { success: true, summary: 3 })).toasts).toEqual([
            'error: Unexpected response from the import',
        ]);
    });
});

// A document the user may only view answers 403 with a JSON body, which the toast reads, never shows raw.
test.each(['device', 'drive'] as const)("a refused import from the %s toasts the server's message", async (source) => {
    toasts.length = 0;
    expect((await importFrom(source, { message: 'You can only view this document' }, 403)).toasts).toEqual([
        'error: You can only view this document',
    ]);
});

describe('the import mode', () => {
    test('rides in the query of an upload with the format its file name ends in, since the body is the file', async () => {
        fetchCalls.length = 0;
        await importFrom('device', { success: true, summary: null }, 200, 'Review.PPTX');
        expect(fetchCalls[0]?.url).toEndWith('/file/deck/import?mode=insert&format=pptx&afterFrameId=fr+1');
    });

    test('rides in the body of a Drive pick, beside its source', async () => {
        fetchCalls.length = 0;
        await importFrom('drive', { success: true, summary: null });
        expect(JSON.parse(String(fetchCalls[0]?.body))).toEqual({
            sourceOwnerId: OWNER,
            sourceMountId: 'm1',
            sourcePathId: 'pptx',
            mode: 'insert',
            afterFrameId: 'fr 1',
        });
    });
});

// A file chooser can be told to show every file, so the picker's filter doesn't hold a wrong one back.
test('a file from the device no format of the document matches is refused without a request', async () => {
    fetchCalls.length = 0;
    toasts.length = 0;
    const { toasts: shown } = await importFrom('device', { success: true, summary: null }, 200, 'notes.txt');
    expect(shown).toEqual(['error: Only .pptx and .odp files can be imported into Slides']);
    expect(fetchCalls).toEqual([]);
});

describe('an import', () => {
    // It writes the document, so an open Version history must show the new version.
    test.each(['device', 'drive'] as const)('from the %s refreshes the version history', async (source) => {
        const { invalidated } = await importFrom(source, { success: true, summary: null });
        expect(hasKey(invalidated, ['versions', OWNER, 'm1', 'deck'])).toBe(true);
    });
});
