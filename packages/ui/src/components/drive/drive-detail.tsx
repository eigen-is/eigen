// The detail column of a Drive view, such as a folder or Recent: Share, Watch and a ⋮ with the item's whole menu in
// its bar; the item's preview, name, Open and Download, its details, sharing and recent activity in its body. A
// layout such as DriveLayout draws it beside the list and says how it closes. A visitor without a login, who may
// not read who has access, gets no sharing section.

import { getDriveItemUrl } from '@workspace/lib/api';
import { useAuth } from '@workspace/lib/auth';
import { formatDateTime } from '@workspace/lib/date';
import { useBreadcrumb, usePathInfo } from '@workspace/lib/drive';
import { formatFileSize } from '@workspace/lib/format';
import { usePerson } from '@workspace/lib/public';
import type { DrivePath } from '@workspace/lib/types/drive';
import { isDocumentType, sharedChainHead, stripEigenExtension } from '@workspace/lib/types/drive';
import type { DriveActionId } from '@workspace/lib/types/drive-actions';
import type { FileActionId } from '@workspace/lib/types/file-subject';
import { parseReference } from '@workspace/lib/types/owner';
import { Button } from '@workspace/ui/components/button';
import { DropdownMenu, DropdownMenuContent } from '@workspace/ui/components/dropdown-menu';
import { KebabTrigger } from '@workspace/ui/components/layout/toolbar';
import { WatchToggleButton } from '@workspace/ui/components/layout/toolbar/watch-toggle-button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@workspace/ui/components/tooltip';
import type { ReactNode } from 'react';
import { DetailColumn } from '../layout/app/detail-column';
import { TooltipButton } from '../layout/toolbar/tooltip-button';
import { DriveAccessList } from './drive-access-list';
import type { DriveActionRunner } from './drive-action-runner';
import { DriveItemMenuItems } from './drive-item-menu';
import { useMountLabel } from './drive-mount-list';
import { DrivePreview } from './drive-preview';
import { getFilePresentation } from './file-presentation';
import { RecentActivity } from './recent-activity';
import { useDriveFileActionRunner } from './use-drive-file-action-runner';

type DriveDetailProps = {
    path: DrivePath;
    // The listing this item sits in, in its display order: Quick preview pages through it.
    siblings: readonly DrivePath[];
    actions: DriveActionRunner;
    // Left out where there is no list to go back to, such as a visitor's lone file: no close is offered.
    onClose?: () => void;
};

export function DriveDetail({ path, siblings, actions, onClose }: DriveDetailProps) {
    const { user } = useAuth();
    const runner = useDriveFileActionRunner(path, siblings, actions.capabilities.canWrite);
    // An arrow key held down a list draws rows it only passes, so whatever else it asks of an item waits for this answer,
    // a refusal included.
    const { isFetched: isAnswered } = usePathInfo(path.ownerId, path.mountId, path.id);

    // The folders above the item, from the parent's breadcrumb, which the open folder has loaded, so its items show them at
    // once. A visitor may not read the folder around a lone public file, so their chain is the item's own.
    const chainEnd = user ? path.parentId : path.id;
    const {
        data: crumbs = [],
        isPending,
        isError,
    } = useBreadcrumb(path.ownerId, path.mountId, chainEnd ?? undefined, isAnswered);
    const chain = crumbs.filter((crumb) => crumb.id !== path.id);

    // The buttons draw the rows the view offers for this item, with the rows' own labels and icons.
    const driveAction = (id: DriveActionId) => actions.actionsFor([path]).find((action) => action.id === id);
    const fileAction = (id: FileActionId) => runner.actions.find((action) => action.id === id);
    const open = driveAction('open');
    const share = driveAction('share');
    const quickLook = fileAction('quick-look');
    const download = fileAction('download');

    // A document opens in its own app; anything the registry previews opens in the quick look.
    const onHeroClick = () => {
        if (isDocumentType(path.type)) actions.run('open', [path]);
        else if (quickLook) runner.run(quickLook);
    };

    const bar = (
        <>
            {share && (
                <TooltipButton
                    icon={share.icon}
                    tooltipText={share.label}
                    onClick={() => actions.run(share.id, [path])}
                />
            )}
            <WatchToggleButton ownerId={path.ownerId} mountId={path.mountId} pathId={isAnswered ? path.id : ''} />
            <DropdownMenu>
                <KebabTrigger />
                <DropdownMenuContent className="w-48">
                    <DriveItemMenuItems items={[path]} actions={actions} runner={runner} />
                </DropdownMenuContent>
            </DropdownMenu>
        </>
    );

    return (
        <DetailColumn width="detail" actions={bar} onClose={onClose}>
            <DrivePreview path={path} isAnswered={isAnswered} onActivate={onHeroClick} className="mb-4" />
            <h2 className="eigen-title truncate mb-3">{stripEigenExtension(path.name)}</h2>
            <div className="flex items-center gap-2 mb-4">
                {open && (
                    <Button size="sm" onClick={() => actions.run(open.id, [path])} className="flex-1">
                        {open.label}
                    </Button>
                )}
                {download && (
                    <TooltipButton
                        icon={download.icon}
                        tooltipText={download.label}
                        className="ml-auto"
                        onClick={() => runner.run(download)}
                    />
                )}
            </div>
            <DetailsSection path={path} chain={chain} isPending={isPending} isError={isError} actions={actions} />
            {user && (
                <>
                    <h3 className="eigen-section-label mt-6 mb-2">Shared with</h3>
                    <DriveAccessList
                        path={path}
                        ancestorBreadcrumb={chain}
                        onShareClick={share && (() => actions.run(share.id, [path]))}
                    />
                </>
            )}
            {isAnswered && <RecentActivity path={path} />}
            {runner.dialogs}
        </DetailColumn>
    );
}

const EXTRA_DETAIL_HIDDEN_KEYS = new Set(['width', 'height', 'duration', 'pageCount', 'webdavProps', 'originalName']);

function DetailsSection({
    path,
    chain,
    isPending,
    isError,
    actions,
}: {
    path: DrivePath;
    chain: readonly DrivePath[];
    isPending: boolean;
    isError: boolean;
    actions: DriveActionRunner;
}) {
    const presentation = getFilePresentation(path.mimeType, path.type, path.name);
    const details = path.details;
    const extraEntries = details ? Object.entries(details).filter(([key]) => !EXTRA_DETAIL_HIDDEN_KEYS.has(key)) : [];

    const mountLabel = useMountLabel(path.ownerId, path.mountId);
    const { displayName: ownerName } = usePerson(parseReference(path.ownerId)?.ref);
    // Cut short above the viewer's reach, the chain no longer starts at the drive, so the owner stands in for it.
    const fromRoot = chain.length > 0 && !sharedChainHead(chain);
    const location = [
        fromRoot ? mountLabel : ownerName,
        ...chain.slice(fromRoot ? 1 : 0).map((folder) => stripEigenExtension(folder.name)),
    ].join(' › ');
    const parent = chain.at(-1);
    const parentHref = parent && getDriveItemUrl(parent);

    return (
        <>
            <h3 className="eigen-section-label mt-2 mb-2">Details</h3>
            <dl className="text-sm space-y-1.5">
                <Row label="Type" value={presentation.label} />
                {/* Drawn empty while the chain loads, so the rows below don't jump when it arrives. */}
                {path.parentId && !isError && (
                    <Row
                        label="Location"
                        value={
                            !isPending && (
                                <Tooltip>
                                    <TooltipTrigger asChild>
                                        {parentHref ? (
                                            <a
                                                href={parentHref}
                                                className="hover:underline"
                                                onClick={(event) => {
                                                    // A modified click keeps the link's own, such as a new tab.
                                                    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
                                                    event.preventDefault();
                                                    actions.run('open', [parent]);
                                                }}
                                            >
                                                {location}
                                            </a>
                                        ) : (
                                            <span>{location}</span>
                                        )}
                                    </TooltipTrigger>
                                    <TooltipContent>{location}</TooltipContent>
                                </Tooltip>
                            )
                        }
                    />
                )}
                <Row label="Size" value={formatFileSize(path.size)} />
                <Row label="Created" value={formatDateTime(path.createdAt)} />
                {details?.width && details.height && (
                    <Row label="Dimensions" value={`${details.width} × ${details.height}`} />
                )}
                {details?.duration && (
                    <Row
                        label="Duration"
                        value={`${Math.floor(details.duration / 60)}:${String(Math.floor(details.duration % 60)).padStart(2, '0')}`}
                    />
                )}
                {details?.pageCount && <Row label="Pages" value={details.pageCount} />}
                {extraEntries.map(([key, value]) => (
                    <Row key={key} label={<span className="capitalize">{key}</span>} value={String(value)} />
                ))}
            </dl>
        </>
    );
}

function Row({ label, value }: { label: ReactNode; value: ReactNode }) {
    return (
        <div className="flex justify-between items-baseline gap-4">
            <dt className="text-muted-foreground shrink-0">{label}</dt>
            <dd className="text-right truncate min-w-0">{value}</dd>
        </div>
    );
}
