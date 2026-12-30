// The sidebar's Compose: it opens a blank composer in the mailbox on screen, the way the C key does.

import { PrimaryActionButton } from '@workspace/ui/components/primary-action-button';
import { useMailDetail } from './hooks/use-mail-detail';

type EmailComposeButtonProps = {
    condensed: boolean;
};

export function EmailComposeButton({ condensed }: EmailComposeButtonProps) {
    const detail = useMailDetail();
    return <PrimaryActionButton label="Compose" condensed={condensed} onClick={() => detail.open({})} />;
}
