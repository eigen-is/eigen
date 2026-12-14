// How to restore one backup of the whole server. A restore replaces the server this page runs on, so the dialog does
// nothing itself: it shows the commands to run in a terminal, with the backup's name filled in and a copy button each.

import { getIndexAppUrl } from '@workspace/lib/api';
import { Button } from '@workspace/ui/components/button';
import {
    CodeBlock,
    CodeBlockActions,
    CodeBlockContent,
    CodeBlockCopyButton,
} from '@workspace/ui/components/code-block';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@workspace/ui/components/dialog';

type RestoreServerDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    name: string;
};

const BACKUP_HELP = 'support/self-hosting/back-up-and-restore';

export function RestoreServerDialog({ open, onOpenChange, name }: RestoreServerDialogProps) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Restore the server</DialogTitle>
                    <DialogDescription>
                        A restore replaces the whole server, this page too, so you start it in a terminal on the server.
                        It checks the backup, shows what it holds and asks before it changes anything, and it keeps the
                        data of today aside.
                    </DialogDescription>
                </DialogHeader>
                <div className="space-y-4 text-sm">
                    <Command label="On the server, in the install folder" command={`./eigen restore ${name}`} />
                    <Command
                        label="To keep a copy elsewhere, on the computer it should go to"
                        command={`scp you@server:/opt/eigen/backups/${name} .`}
                    />
                    <p className="text-muted-foreground">
                        The help center explains{' '}
                        <HelpLink path={`${BACKUP_HELP}#put-a-backup-back`}>a restore</HelpLink>, a{' '}
                        <HelpLink path="support/self-hosting/move-to-another-server">move to a new server</HelpLink> and
                        how to get{' '}
                        <HelpLink path={`${BACKUP_HELP}#restore-one-user-or-team-from-a-server-backup`}>
                            one user or team
                        </HelpLink>{' '}
                        out of this backup.
                    </p>
                </div>
                <DialogFooter>
                    <Button onClick={() => onOpenChange(false)}>OK</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function Command({ label, command }: { label: string; command: string }) {
    return (
        <div className="space-y-1.5">
            <p>{label}</p>
            <CodeBlock size="sm">
                <CodeBlockActions>
                    <CodeBlockCopyButton value={command} />
                </CodeBlockActions>
                <CodeBlockContent>{command}</CodeBlockContent>
            </CodeBlock>
        </div>
    );
}

function HelpLink({ path, children }: { path: string; children: string }) {
    return (
        <a href={getIndexAppUrl(path)} target="_blank" rel="noreferrer" className="text-link hover:underline">
            {children}
        </a>
    );
}
