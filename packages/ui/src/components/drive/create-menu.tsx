// The rows of Drive's create menu, such as New folder, New doc and Upload file. The sidebar's New menu, the phone's +
// and a right-click on a listing draw them, each only the rows its view hands a callback for.

import { EIGEN_DOC_ICONS } from '@workspace/lib/eigendoc-icons';
import type { EigenDocType } from '@workspace/lib/types/drive';
import { EIGEN_DOC_TYPES, newDocumentLabel } from '@workspace/lib/types/drive';
import type { LucideIcon } from 'lucide-react';
import { FolderPlus, UploadIcon } from 'lucide-react';
import { DropdownMenuItem } from '../dropdown-menu';

export type CreateCallbacks = {
    onCreateFolder?: () => void;
    onCreateEigenDoc?: Partial<Record<EigenDocType, () => void>>;
    onUploadFile?: () => void;
};

type CreateMenuKind = 'folder' | 'upload' | EigenDocType;
type CreateMenuDef = { kind: CreateMenuKind; icon: LucideIcon; label: string; buttonLabel: string };

const CREATE_MENU_DEFS: CreateMenuDef[] = [
    { kind: 'folder', icon: FolderPlus, label: 'New folder', buttonLabel: 'New folder' },
    ...EIGEN_DOC_TYPES.map((type): CreateMenuDef => {
        const label = newDocumentLabel(type);
        return { kind: type, icon: EIGEN_DOC_ICONS[type], label, buttonLabel: label };
    }),
    { kind: 'upload', icon: UploadIcon, label: 'Upload file', buttonLabel: 'Upload' },
];

type CreateMenuItem = CreateMenuDef & { onSelect: () => void };

export function getCreateMenuItems(cb: CreateCallbacks): CreateMenuItem[] {
    return CREATE_MENU_DEFS.flatMap((def) => {
        const onSelect =
            def.kind === 'folder'
                ? cb.onCreateFolder
                : def.kind === 'upload'
                  ? cb.onUploadFile
                  : cb.onCreateEigenDoc?.[def.kind];
        return onSelect ? [{ ...def, onSelect }] : [];
    });
}

export function CreateMenuRows({ items, disabled }: { items: CreateMenuItem[]; disabled?: boolean }) {
    return items.map(({ kind, icon: Icon, label, onSelect }) => (
        <DropdownMenuItem key={kind} disabled={disabled} onClick={onSelect}>
            <Icon className="h-4 w-4" />
            {label}
        </DropdownMenuItem>
    ));
}
