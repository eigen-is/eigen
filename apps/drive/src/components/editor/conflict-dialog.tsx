// Asks what to do when a save finds the file changed on the server since the editor opened it: overwrite it, reload
// the server's version or download the user's own. The text editors, such as the markdown editor, open it on a save.

import { Button } from '@workspace/ui/components/button';
import { DialogFooter } from '@workspace/ui/components/dialog';
import { FormDialog } from '@workspace/ui/components/form-dialog';

type ConflictDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onOverwrite: () => void;
    onReload: () => void;
    onDownload: () => void;
};

export function ConflictDialog({ open, onOpenChange, onOverwrite, onReload, onDownload }: ConflictDialogProps) {
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title="File conflict"
            description="This file was modified since you opened it. What would you like to do?"
            size="sm"
        >
            <DialogFooter>
                <Button variant="outline" onClick={onDownload}>
                    Download your version
                </Button>
                <Button variant="outline" onClick={onReload}>
                    Reload server version
                </Button>
                <Button onClick={onOverwrite}>Overwrite</Button>
            </DialogFooter>
        </FormDialog>
    );
}
