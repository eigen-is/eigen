// One muted line in Mail that says something about what is shown, such as that a message's remote images are hidden or
// that the away reply is on, with the action that changes it right behind the words.

import { Button } from '../button';

type MailNoticeProps = { text: string; action: string; onAction?: () => void };

export function MailNotice({ text, action, onAction }: MailNoticeProps) {
    return (
        <p className="text-xs text-muted-foreground">
            {text}
            {onAction && (
                <>
                    {' '}
                    <Button
                        type="button"
                        variant="link"
                        size="xs"
                        className="h-auto px-0 text-foreground"
                        onClick={onAction}
                    >
                        {action}
                    </Button>
                </>
            )}
        </p>
    );
}
