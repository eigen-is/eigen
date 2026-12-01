// One row of activity, shared by the notification bell and the Drive activity panel: who acted, what they did, the
// item and one detail, and when. A row that opens something is a link or a button.

import { formatTimeAgo } from '@workspace/lib/date';
import type { Reference } from '@workspace/lib/types/owner';
import { cn } from '@workspace/ui/lib/utils';
import type { KeyboardEvent, ReactNode } from 'react';
import { UnreadDot } from './unread-dot';
import { UserAvatar } from './user/user-avatar';

export type ActivityRowProps = {
    // Nobody for a row no person caused, such as a mail or a team's share.
    actor: Reference | null;
    badge?: ReactNode;
    action: ReactNode;
    primary?: ReactNode;
    secondary?: ReactNode;
    createdAt: Date;
    unread?: boolean;
    // href and onOpen are alternatives, href wins: a link lets cmd/middle-click open a new tab, so rows
    // with a URL take it. Never combine href with interactive `trailing` — a button inside <a> is invalid HTML.
    href?: string;
    onOpen?: () => void;
    trailing?: ReactNode;
    className?: string;
};

export function ActivityRow({
    actor,
    badge,
    action,
    primary,
    secondary,
    createdAt,
    unread,
    href,
    onOpen,
    trailing,
    className,
}: ActivityRowProps) {
    const rowClassName = cn(
        'relative flex items-start gap-3 app-gutter-x py-2.5 transition-colors',
        (href || onOpen) && 'cursor-pointer hover:bg-muted/50',
        className,
    );

    const content = (
        <>
            {/* Unread looks as it does in Mail's list: a dot centered in the left gutter, and bolder text. */}
            {unread && (
                <span aria-hidden className="absolute left-0 top-3.5 flex w-(--app-gutter-x) justify-center">
                    <UnreadDot className="static bg-(--app-current-color)" />
                </span>
            )}
            <div className="relative shrink-0 pt-0.5">
                <UserAvatar reference={actor ?? undefined} size="sm" />
                {badge ? <div className="absolute -right-0.5 -bottom-0.5">{badge}</div> : null}
            </div>
            <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                    <span
                        className={cn(
                            'min-w-0 flex-1 line-clamp-2 text-xs text-muted-foreground',
                            unread && 'font-semibold text-foreground',
                        )}
                    >
                        {action}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground/70">{formatTimeAgo(createdAt)}</span>
                </div>
                {primary ? <p className={cn('line-clamp-2 text-sm', unread && 'font-medium')}>{primary}</p> : null}
                {secondary ? <p className="line-clamp-2 text-sm text-muted-foreground">{secondary}</p> : null}
            </div>
            {trailing}
        </>
    );

    // An <a href> is focusable and activates on Enter by itself — no key shim, and cmd/middle-click work.
    if (href)
        return (
            <a className={rowClassName} href={href}>
                {content}
            </a>
        );

    const interactive = onOpen
        ? {
              role: 'button' as const,
              tabIndex: 0,
              onClick: onOpen,
              onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
                  // Only the row itself acts on Enter/Space — not keystrokes bubbling from trailing controls.
                  if (e.target !== e.currentTarget) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onOpen();
                  }
              },
          }
        : {};

    return (
        <div className={rowClassName} {...interactive}>
            {content}
        </div>
    );
}
