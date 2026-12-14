// One backup in a list of the Admin app, the server's, an account's or a safety copy: its date, a line on what it is, a
// badge on how its check went, the button for what one does with it next, such as Restore, and a menu with the rest.
// What the backup lacks or what went wrong stands under it, and a long list of that stays folded until it is opened.

import { formatDateTime } from '@workspace/lib/date';
import type { BackupVerifyRecord } from '@workspace/lib/types/backup';
import { Badge } from '@workspace/ui/components/badge';
import { Button } from '@workspace/ui/components/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@workspace/ui/components/collapsible';
import { MenuSections } from '@workspace/ui/components/context-menu';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from '@workspace/ui/components/dropdown-menu';
import { KebabTrigger } from '@workspace/ui/components/layout/toolbar';
import { cn } from '@workspace/ui/lib/utils';
import type { LucideIcon } from 'lucide-react';
import { Archive, ChevronRight, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';

type BackupRowProps = {
    icon?: LucideIcon;
    createdAt: Date;
    detail: string;
    badges?: ReactNode;
    // What one does with this backup next: absent while there is nothing to do with it but delete it.
    primary?: { label: string; disabled?: boolean; onClick: () => void };
    // Menu items above Delete, such as Download.
    menu?: ReactNode;
    onDelete: () => void;
    deleteDisabled: boolean;
    children?: ReactNode;
};

export function BackupRow({
    icon: Icon = Archive,
    createdAt,
    detail,
    badges,
    primary,
    menu,
    onDelete,
    deleteDisabled,
    children,
}: BackupRowProps) {
    return (
        <div className="space-y-1 py-2">
            <div className="flex items-center gap-3">
                <Icon className="h-4 w-4 text-muted-foreground shrink-0" />
                {/* On a phone the badges drop under the date, which would have no room beside them. */}
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
                    <div className="min-w-32 flex-1">
                        <div className="text-sm truncate">{formatDateTime(createdAt)}</div>
                        <div className="text-xs text-muted-foreground break-words">{detail}</div>
                    </div>
                    <div className="flex flex-wrap gap-x-3 gap-y-1 empty:hidden">{badges}</div>
                </div>
                {primary && (
                    <Button variant="outline" size="sm" disabled={primary.disabled} onClick={primary.onClick}>
                        {primary.label}
                    </Button>
                )}
                <DropdownMenu>
                    <KebabTrigger />
                    <DropdownMenuContent align="end">
                        <MenuSections
                            output={menu}
                            destructive={
                                <DropdownMenuItem variant="destructive" disabled={deleteDisabled} onSelect={onDelete}>
                                    <Trash2 />
                                    Delete
                                </DropdownMenuItem>
                            }
                        />
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
            {children}
        </div>
    );
}

// The verify status is a server word; this is the one an admin reads.
const VERIFY_LABEL: Record<BackupVerifyRecord['status'], string> = {
    verified: 'Verified',
    failed: 'Failed',
    unverified: 'Not verified',
};

export function VerifyBadge({ verify }: { verify: BackupVerifyRecord }) {
    const label = VERIFY_LABEL[verify.status];
    if (verify.status === 'verified') return <Badge variant="secondary">{label}</Badge>;
    if (verify.status === 'failed') return <Badge variant="destructive">{label}</Badge>;
    return <Badge variant="outline">{label}</Badge>;
}

const NOTE_TONE = {
    muted: 'text-muted-foreground',
    warning: 'text-warning',
    destructive: 'text-destructive',
} as const;

type BackupNoteProps = {
    tone?: keyof typeof NOTE_TONE;
    children: ReactNode;
};

export function BackupNote({ tone = 'muted', children }: BackupNoteProps) {
    return <p className={cn('pl-7 text-xs break-words', NOTE_TONE[tone])}>{children}</p>;
}

type BackupNotesProps = {
    tone: keyof typeof NOTE_TONE;
    title: string;
    lines: readonly string[];
};

// A verify record carries up to a hundred and one lines, so the opened list scrolls.
export function BackupNotes({ tone, title, lines }: BackupNotesProps) {
    if (lines.length === 0) return null;
    return (
        <Collapsible className={cn('pl-7 text-xs', NOTE_TONE[tone])}>
            <CollapsibleTrigger className="group flex items-center gap-1 hover:underline">
                {title} ({lines.length})
                <ChevronRight className="h-3 w-3 transition-transform group-data-[state=open]:rotate-90" />
            </CollapsibleTrigger>
            <CollapsibleContent>
                <ul className="mt-1 max-h-48 list-disc space-y-1 overflow-y-auto pl-4 break-words">
                    {lines.map((line) => (
                        <li key={line}>{line}</li>
                    ))}
                </ul>
            </CollapsibleContent>
        </Collapsible>
    );
}

export function VerifyFailures({ verify }: { verify: BackupVerifyRecord }) {
    if (verify.status !== 'failed') return null;
    return <BackupNotes tone="destructive" title="Failed checks" lines={verify.failures} />;
}
