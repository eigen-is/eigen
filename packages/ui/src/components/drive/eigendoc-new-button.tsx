// The New button at the top of a document app's sidebar, such as Docs' New doc. It opens the dialog that names the
// document and picks its folder, which starts at the root folder of the drive on screen. EigenDocRoot draws it.

import type { DrivePath } from '@workspace/lib/types/drive';
import { PrimaryActionButton } from '@workspace/ui/components/primary-action-button';
import { useState } from 'react';
import { DriveCreateEigenDoc } from './drive-create-eigendoc';
import type { EigenDocAppConfig } from './eigendoc-config';

type EigenDocNewButtonProps = {
    config: EigenDocAppConfig;
    rootPath: DrivePath | null;
    condensed?: boolean;
};

export function EigenDocNewButton({ config, rootPath, condensed = false }: EigenDocNewButtonProps) {
    const [createOpen, setCreateOpen] = useState(false);
    return (
        <>
            <PrimaryActionButton label={config.newLabel} condensed={condensed} onClick={() => setCreateOpen(true)} />
            <DriveCreateEigenDoc
                open={createOpen}
                onOpenChange={setCreateOpen}
                type={config.type}
                defaultOwnerId={rootPath?.ownerId}
                defaultFolderId={rootPath?.id}
                defaultMountId={rootPath?.mountId}
            />
        </>
    );
}
