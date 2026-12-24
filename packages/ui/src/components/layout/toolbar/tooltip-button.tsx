// The icon-only button of every toolbar, panel and dialog: flat, with its tooltip as its name. While it is pending, its
// icon stays until the button's spinner shows, which takes its place. It takes no outline variant, so an icon can't grow
// a border: only a button with text has an edge.

import type { LucideIcon } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { Button } from '../../button';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../tooltip';

type TooltipButtonProps = {
    icon: LucideIcon;
    tooltipText: string;
    onClick?: () => void;
    variant?: 'default' | 'ghost';
    className?: string;
    disabled?: boolean;
    pending?: boolean;
    active?: boolean;
    preventFocusLoss?: boolean;
    type?: 'button' | 'submit' | 'reset';
    // For a button that switches a mode on and off.
    'aria-pressed'?: boolean;
};

export const TooltipButton = ({
    icon: Icon,
    tooltipText,
    onClick,
    variant = 'ghost',
    className,
    disabled = false,
    pending = false,
    active = false,
    preventFocusLoss = false,
    type,
    'aria-pressed': ariaPressed,
}: TooltipButtonProps) => {
    const resolvedVariant = active ? 'secondary' : variant;

    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <Button
                    variant={resolvedVariant}
                    size="icon"
                    className={cn('h-8 w-8 cursor-pointer', className)}
                    disabled={disabled}
                    pending={pending}
                    type={type}
                    // The button has no text, so the tooltip is its name.
                    aria-label={tooltipText}
                    aria-pressed={ariaPressed}
                    onClick={onClick}
                    // Keeps the focus where it was on a press. The click still fires.
                    onMouseDown={preventFocusLoss ? (e: React.MouseEvent) => e.preventDefault() : undefined}
                >
                    <Icon className={cn('h-4 w-4', pending && 'eigen-until-late')} />
                </Button>
            </TooltipTrigger>
            <TooltipContent>{tooltipText}</TooltipContent>
        </Tooltip>
    );
};
