// The file-action runner performs a row of the shared file action registry for one subject, such as Download, Save to
// Drive or a convert, and owns the dialogs those rows open, such as a picker, a progress box or what a convert left
// out. A host such as the file preview or a chip's context menu builds one runner and renders its dialogs once, so a
// picker outlives the menu that opened it.

import { openDocument } from '@workspace/lib/api';
import { useImportContactsFile } from '@workspace/lib/contacts';
import { triggerDownload } from '@workspace/lib/download';
import { useConvertDocument } from '@workspace/lib/drive';
import { importSourceOf, subjectInfo } from '@workspace/lib/file-subject';
import { useImportMail } from '@workspace/lib/mail';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { ConvertResult, ConvertTarget } from '@workspace/lib/types/drive-convert';
import type { FileAction, FileActionId, FileImportSource, FileSubject } from '@workspace/lib/types/file-subject';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { useDialogValue } from '../../hooks/use-dialog-value';
import { ImportToCalendarPicker } from '../calendar/import-to-calendar-picker';
import { ConfirmDialog } from '../confirm-dialog';
import { IMPORTING_CONTACTS_TITLE } from '../contacts/transfer-titles';
import { ProgressDialog } from '../drive/progress-dialog';
import { SaveToDrivePicker } from '../drive/save-to-drive-picker';
import { usePreview } from '../preview-provider/preview-context';
import { useFileActions } from './use-file-actions';

export type FileActionRunner = {
    // The menu draws its rows from the subject the runner acts on, so a host can never pair two.
    subject: FileSubject | null;
    // The rows to draw for this subject and this viewer, the host's own exclusions already dropped.
    actions: FileAction[];
    run: (action: FileAction) => void;
    // For a host with a set of its own to save: the overlay's "Save all" row.
    openPicker: (subjects: FileSubject[]) => void;
    // Rendered once by the host, so a picker opened from a menu row outlives the menu that closed.
    dialogs: ReactNode;
    isPending: boolean;
};

// What a row that opens a picker acts on, snapshotted: a host whose subject is state has none left by
// the time the picker is confirmed. A convert saves first, and its label names the row that asked.
type PickerState = { subjects: FileSubject[]; convert?: { targetType: ConvertTarget; label: string } };

const CONVERT_TITLES: Record<ConvertTarget, { running: string; done: string }> = {
    eigensheets: { running: 'Converting to sheet', done: 'Converted to sheet' },
    eigendoc: { running: 'Converting to document', done: 'Converted to document' },
    eigenslides: { running: 'Converting to slides', done: 'Converted to slides' },
};

// A host whose subject is state (the right-clicked chip or row) passes null while there is none;
// `exclude` drops a row the host draws itself (the overlay is Quick Look, so it drops that one).
export function useFileActionRunner(
    subject: FileSubject | null,
    siblings?: FileSubject[],
    exclude?: readonly FileActionId[],
): FileActionRunner {
    const { openPreview } = usePreview();
    const convertDocument = useConvertDocument();
    const importContacts = useImportContactsFile();
    const importMail = useImportMail();
    const actions = useFileActions(subject, exclude);
    // Open is its own flag: the closed picker keeps its subjects so its title holds through the exit animation.
    const [picker, setPicker] = useState<PickerState>({ subjects: [] });
    const [pickerOpen, setPickerOpen] = useState(false);
    const [calendarPickerOpen, setCalendarPickerOpen] = useState(false);
    // A convert whose file held something that did not come over, which the user reads before the document opens.
    const converted = useDialogValue<ConvertResult & { targetType: ConvertTarget }>();

    const openPicker = (subjects: FileSubject[], convert?: PickerState['convert']) => {
        if (subjects.length === 0) return;
        setPicker({ subjects, convert });
        setPickerOpen(true);
    };

    const convertPath = (path: DrivePath, targetType: ConvertTarget) => {
        if (!path.parentId) return;
        convertDocument.mutate(
            { ownerId: path.ownerId, mountId: path.mountId, pathId: path.id, parentId: path.parentId, targetType },
            {
                onSuccess: (result) => {
                    if (result.summary) converted.openDialog({ ...result, targetType });
                    else openDocument(result.path);
                },
            },
        );
    };

    const convert = (targetType: ConvertTarget, label: string) => {
        if (!subject) return;
        if (!subject.drive || subject.attachment) openPicker([subject], { targetType, label });
        else convertPath(subject.drive, targetType);
    };

    // Where the bytes come from is one derivation, shared with the calendar picker; the mutation that
    // takes it is the only thing that differs per format.
    const runImport = (mutate: (source: FileImportSource) => void) => {
        if (!subject) return;
        const source = importSourceOf(subject);
        if (source) mutate(source);
    };

    const isPending = convertDocument.isPending || importContacts.isPending || importMail.isPending;

    const run = (action: FileAction) => {
        // The command palette opens over a progress box, and a second convert would drop the first one's answer.
        if (!subject || isPending) return;
        switch (action.id) {
            case 'quick-look':
                openPreview(subject, siblings);
                return;
            case 'download': {
                const { downloadUrl } = subjectInfo(subject);
                if (downloadUrl) triggerDownload(downloadUrl);
                return;
            }
            case 'save-to-drive':
                openPicker([subject]);
                return;
            case 'convert-to-sheet':
                convert('eigensheets', action.label);
                return;
            case 'convert-to-document':
                convert('eigendoc', action.label);
                return;
            case 'convert-to-slides':
                convert('eigenslides', action.label);
                return;
            case 'import-contacts':
                runImport(importContacts.mutate);
                return;
            case 'import-mail':
                runImport((source) => importMail.mutate({ source, ownerId: subject.mail?.ownerId }));
                return;
            // This import needs a calendar first, so the picker runs it. Snapshotted like a save, since the menu
            // has closed by the time the picker is confirmed.
            case 'import-calendar':
                setPicker({ subjects: [subject] });
                setCalendarPickerOpen(true);
                return;
        }
    };

    return {
        subject,
        actions,
        run,
        openPicker,
        // Mounted while closed: "Download instead" fires staggered downloads from timers the picker clears on unmount.
        dialogs: (
            <>
                <SaveToDrivePicker
                    subjects={picker.subjects}
                    open={pickerOpen}
                    title={picker.convert?.label}
                    confirmLabel={picker.convert && 'Save and convert'}
                    onClose={() => setPickerOpen(false)}
                    // A convert row acts on one file, so its save made one.
                    onSaved={([path]) => {
                        if (picker.convert) convertPath(path, picker.convert.targetType);
                    }}
                    onPartialFailure={(failed) => openPicker(failed, picker.convert)}
                />
                <ImportToCalendarPicker
                    subject={picker.subjects[0] ?? null}
                    open={calendarPickerOpen}
                    onClose={() => setCalendarPickerOpen(false)}
                />
                <ProgressDialog
                    open={convertDocument.isPending}
                    title={
                        convertDocument.variables ? CONVERT_TITLES[convertDocument.variables.targetType].running : ''
                    }
                />
                {converted.value && (
                    <ConfirmDialog
                        open={converted.open}
                        onOpenChange={converted.setOpen}
                        title={CONVERT_TITLES[converted.value.targetType].done}
                        description={converted.value.summary}
                        cancelText="Close"
                        confirmText="Open"
                        onConfirm={() => converted.value && openDocument(converted.value.path)}
                    />
                )}
                <ProgressDialog open={importContacts.isPending} title={IMPORTING_CONTACTS_TITLE} />
                <ProgressDialog open={importMail.isPending} title="Importing mail" />
            </>
        ),
        isPending,
    };
}
