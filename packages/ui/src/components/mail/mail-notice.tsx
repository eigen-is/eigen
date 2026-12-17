// One muted line in Mail that says something about what is shown, such as that a message's remote images are hidden or
// that the away reply is on. Right behind the words stands what changes it: a button, or a link to where it is set.

import { Button } from '../button';

type MailNoticeProps = { text: string; action: string; onAction?: () => void; href?: string };

export function MailNotice({ text, action, onAction, href }: MailNoticeProps) {
    return (
        <p className="text-xs text-muted-foreground">
            {text}
            {(onAction || href) && (
                <>
                    {' '}
                    <Button
                        type="button"
                        variant="link"
                        size="xs"
                        className="h-auto px-0 text-foreground"
                        onClick={onAction}
                        asChild={!!href}
                    >
                        {href ? <a href={href}>{action}</a> : action}
                    </Button>
                </>
            )}
        </p>
    );
}
