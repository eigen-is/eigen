// The icon-only button of every toolbar, panel and dialog: flat, with its tooltip as its name. While it is pending, its
// icon stays until the button's spinner shows, which takes its place. It takes no outline variant, so an icon can't grow
// a border: only a button with text has an edge. A menu's trigger, such as the ⋮, wraps it and hands it the rest.

import type { LucideIcon } from 'lucide-react';
import type { ComponentProps } from 'react';
import { cn } from '../../../lib/utils';
import { Button } from '../../button';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../tooltip';

type TooltipButtonProps = Omit<ComponentProps<'button'>, 'aria-label' | 'children'> & {
    icon: LucideIcon;
    tooltipText: string;
    variant?: 'default' | 'ghost';
    pending?: boolean;
    active?: boolean;
    // Keeps the focus where it was on a press. The click still fires.
    preventFocusLoss?: boolean;
};

export const TooltipButton = ({
    icon: Icon,
    tooltipText,
    variant = 'ghost',
    className,
    pending = false,
    active = false,
    preventFocusLoss = false,
    ...props
}: TooltipButtonProps) => (
    <Tooltip>
        <TooltipTrigger asChild>
            <Button
                variant={active ? 'secondary' : variant}
                size="icon"
                className={cn('h-8 w-8 cursor-pointer', className)}
                pending={pending}
                // The button has no text, so the tooltip is its name.
                aria-label={tooltipText}
                onMouseDown={preventFocusLoss ? (e) => e.preventDefault() : undefined}
                {...props}
            >
                <Icon className={cn('h-4 w-4', pending && 'eigen-until-late')} />
            </Button>
        </TooltipTrigger>
        <TooltipContent>{tooltipText}</TooltipContent>
    </Tooltip>
);
