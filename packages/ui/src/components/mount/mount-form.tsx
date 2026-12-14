// The fields of a Drive mount's dialog: its name, its storage type and its maximum size, with the S3 fields when a
// bucket is picked. It renders inside a FormDialog, such as the admin's Add mount and Edit mount, and mounts with it,
// so each opening starts from the values it is given, a saved bucket's secret left blank for the server to keep.
// A missing name, a size below the minimum or a missing S3 field shows under its field once Save was pressed; otherwise
// the submit hands the values on and the dialog waits.

import { isStorageType, STORAGE_TYPE_HINTS, STORAGE_TYPE_LABELS } from '@workspace/lib/constants/mount';
import { QUOTA_MIN_MB } from '@workspace/lib/constants/settings';
import type { MountStorageType, S3Config, S3ConfigView } from '@workspace/lib/types/mount';
import { EMPTY_S3, isS3ConfigValid, mountStorageIdentity, toS3Draft } from '@workspace/lib/types/mount';
import type { S3CheckResult, S3HardenResult } from '@workspace/lib/types/settings';
import { FIELD_MESSAGES } from '@workspace/lib/validation';
import { useId, useState } from 'react';
import { Field, FieldDescription, FieldLabel } from '../field';
import { FormDialogForm } from '../form-dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../select';
import { TextField } from '../text-field';
import { S3ConfigCard } from './s3-config-card';

export type MountFormValues = {
    name: string;
    storageType: MountStorageType;
    maxSizeMB: number;
    s3Config?: S3Config;
};

type MountFormProps = {
    defaultStorageType?: MountStorageType;
    defaultMaxSizeMB?: number;
    initialValues?: Partial<Omit<MountFormValues, 's3Config'>> & { s3Config?: S3ConfigView };
    onSubmit: (values: MountFormValues) => Promise<void>;
    onS3Check: (config: S3Config) => Promise<S3CheckResult>;
    onS3Harden: (config: S3Config, noncurrentDays: number) => Promise<S3HardenResult>;
    submitLabel: string;
    isEdit?: boolean;
};

export function MountForm({
    defaultStorageType = 'local',
    defaultMaxSizeMB = 500,
    initialValues,
    onSubmit,
    onS3Check,
    onS3Harden,
    submitLabel,
    isEdit = false,
}: MountFormProps) {
    const savedS3 = initialValues?.s3Config;
    const [initial] = useState(
        (): { name: string; storageType: MountStorageType; size: string; s3Config: S3Config } => ({
            name: initialValues?.name ?? '',
            storageType: initialValues?.storageType ?? defaultStorageType,
            // As typed, so a value below the minimum stays to be corrected.
            size: String(initialValues?.maxSizeMB ?? defaultMaxSizeMB),
            s3Config: savedS3 ? toS3Draft(savedS3) : EMPTY_S3,
        }),
    );
    const [draft, setDraft] = useState(initial);
    const id = useId();
    const update = (patch: Partial<typeof draft>) => setDraft((current) => ({ ...current, ...patch }));
    const isS3 = draft.storageType === 's3';
    const problems = {
        name: !draft.name.trim() && FIELD_MESSAGES.nameMissing,
        size: Number(draft.size) < QUOTA_MIN_MB && `Use at least ${QUOTA_MIN_MB} MB`,
    };

    return (
        <FormDialogForm
            changed={
                draft.name !== initial.name ||
                draft.size !== initial.size ||
                mountStorageIdentity(draft) !== mountStorageIdentity(initial)
            }
            submitLabel={submitLabel}
            onSubmit={() => {
                const { name, storageType, size, s3Config } = draft;
                const s3Invalid = isS3 && !isS3ConfigValid(s3Config, savedS3);
                if (Object.values(problems).some(Boolean) || s3Invalid) return false;
                return onSubmit({
                    name: name.trim(),
                    storageType,
                    maxSizeMB: Number(size),
                    s3Config: isS3 ? s3Config : undefined,
                });
            }}
        >
            <TextField
                label="Name"
                value={draft.name}
                onChange={(name) => update({ name })}
                placeholder="e.g. shared files"
                problem={problems.name}
            />

            <Field>
                <FieldLabel htmlFor={`${id}-type`}>Storage type</FieldLabel>
                <Select
                    value={draft.storageType}
                    onValueChange={(value) => isStorageType(value) && update({ storageType: value })}
                    disabled={isEdit}
                >
                    <SelectTrigger id={`${id}-type`}>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {Object.entries(STORAGE_TYPE_LABELS).map(([value, label]) => (
                            <SelectItem key={value} value={value}>
                                {label}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <FieldDescription>{STORAGE_TYPE_HINTS[draft.storageType]}</FieldDescription>
            </Field>

            <TextField
                label="Max size (MB)"
                type="number"
                min={QUOTA_MIN_MB}
                value={draft.size}
                onChange={(size) => update({ size })}
                problem={problems.size}
            />

            {isS3 && (
                <S3ConfigCard
                    value={draft.s3Config}
                    onChange={(s3Config) => update({ s3Config })}
                    onCheck={onS3Check}
                    onHarden={onS3Harden}
                    isEdit={isEdit}
                    saved={savedS3}
                />
            )}
        </FormDialogForm>
    );
}
