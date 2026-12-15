// The dialog that picks a Drive folder, and in create mode a name, such as for a new folder, a new Eigen document, a
// copy or move, or Save to Drive, which can offer a download instead. Confirm waits for a folder: a picker opened with
// none confirms its drive's root, once that has loaded. A blank name, a name the folder has already, or a folder the
// host refuses gets its reason under its field. Esc, the X and a click outside ask "Discard changes?" once a name is
// typed; a pick alone loses nothing typed, so it closes at once.

import { useAuth } from '@workspace/lib/auth';
import { isNameTaken, useResolvedDriveLocation } from '@workspace/lib/drive';
import type { DriveLocationValue } from '@workspace/lib/types/drive-view';
import { DEFAULT_MOUNT_ID } from '@workspace/lib/types/mount';
import { FIELD_MESSAGES } from '@workspace/lib/validation';
import { FooterTool, FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { TextField } from '@workspace/ui/components/text-field';
import { cn } from '@workspace/ui/lib/utils';
import { Download } from 'lucide-react';
import { useRef, useState } from 'react';
import { DriveLocationField } from './drive-location-field';

type DriveLocationPickerProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    mode: 'create' | 'folder';
    onConfirm: (location: DriveLocationValue & { name?: string }) => void | Promise<void>;
    // Why a folder can't take what the picker is for, such as a move to another drive, shown under the location.
    refuseLocation?: (location: DriveLocationValue) => string | undefined;
    onDownloadInstead?: () => void;
    title: string;
    defaultOwnerId?: string;
    defaultMountId?: string;
    defaultFolderId?: string;
    nameLabel?: string;
    confirmLabel: string;
};

export function DriveLocationPicker({ open, onOpenChange, title, ...form }: DriveLocationPickerProps) {
    return (
        <FormDialog open={open} onOpenChange={onOpenChange} title={title}>
            <DriveLocationPickerForm {...form} />
        </FormDialog>
    );
}

function DriveLocationPickerForm({
    mode,
    onConfirm,
    refuseLocation,
    onDownloadInstead,
    defaultOwnerId,
    defaultMountId = DEFAULT_MOUNT_ID,
    defaultFolderId = '',
    nameLabel = 'Name',
    confirmLabel,
}: Omit<DriveLocationPickerProps, 'open' | 'onOpenChange' | 'title'>) {
    const { user } = useAuth();
    const nameRef = useRef<HTMLInputElement>(null);
    const [name, setName] = useState('');
    // The server's reason for the name last sent, until the name or the folder changes.
    const [taken, setTaken] = useState<string>();
    const [expanded, setExpanded] = useState(mode !== 'create');
    const place = { ownerId: defaultOwnerId || user?.id || '', mountId: defaultMountId, folderId: defaultFolderId };
    const [location, setLocation] = useState<DriveLocationValue>(place);
    const [locationRefusal, setLocationRefusal] = useState<string>();
    const destination = useResolvedDriveLocation(location);
    // Both reasons were about the folder left, so neither stays.
    const moveTo = (next: DriveLocationValue) => {
        setLocation(next);
        setTaken(undefined);
        setLocationRefusal(undefined);
    };

    // A host that names another place while the picker is open, such as once the viewer's teams have loaded, moves it.
    // The typed name stays.
    const placeKey = `${defaultOwnerId}/${defaultMountId}/${defaultFolderId}`;
    const [shownPlace, setShownPlace] = useState(placeKey);
    if (shownPlace !== placeKey) {
        setShownPlace(placeKey);
        moveTo(place);
    }

    const hasName = mode === 'create';
    const problem = hasName && !name.trim() && FIELD_MESSAGES.nameMissing;

    const confirm = async () => {
        const refusal = refuseLocation?.(destination);
        setLocationRefusal(refusal);
        if (refusal || problem) return false;
        try {
            await onConfirm({ ...destination, name: hasName ? name.trim() : undefined });
        } catch (error) {
            if (!hasName || !isNameTaken(error)) throw error;
            setTaken(error.message);
            return false;
        }
    };

    return (
        <FormDialogForm
            onSubmit={confirm}
            changed={name !== ''}
            submitLabel={confirmLabel}
            canSubmit={!!destination.folderId}
            footerStart={
                onDownloadInstead && <FooterTool icon={Download} label="Download instead" onClick={onDownloadInstead} />
            }
            // The dialog stays within 600px, or 520px with no name, of which its title and the gap under it take 34px.
            className={cn(expanded && ['h-[80vh]', hasName ? 'max-h-[calc(600px-34px)]' : 'max-h-[calc(520px-34px)]'])}
        >
            {/* Edge to edge, so the folder browser's line spans the dialog. */}
            <div className="-mx-(--app-dialog-p) flex min-h-0 flex-1 flex-col">
                {hasName && (
                    <TextField
                        ref={nameRef}
                        label={nameLabel}
                        className="px-(--app-dialog-p) pb-2"
                        value={name}
                        onChange={(next) => {
                            setName(next);
                            setTaken(undefined);
                        }}
                        problem={problem}
                        error={taken}
                    />
                )}
                <DriveLocationField
                    value={location}
                    onChange={moveTo}
                    expanded={expanded}
                    // The name keeps the focus, so Enter still creates once the folder is picked.
                    onExpandedChange={(next) => {
                        setExpanded(next);
                        nameRef.current?.focus();
                    }}
                    error={locationRefusal}
                />
            </div>
        </FormDialogForm>
    );
}
