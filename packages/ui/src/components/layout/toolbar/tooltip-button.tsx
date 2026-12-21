// The icon-only button of every toolbar, panel and dialog: flat, with its tooltip as its name. It takes no outline
// variant, so an icon can't grow a border: only a button with text has an edge. A Radix trigger with asChild, such as
// a popover's, can wrap it, as it hands its ref and open state on to the button.

import type { LucideIcon } from 'lucide-react';
import type { ComponentProps, MouseEvent } from 'react';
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
} & Omit<
    ComponentProps<'button'>,
    'aria-label' | 'children' | 'className' | 'disabled' | 'onClick' | 'onMouseDown' | 'type'
>;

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
    ...trigger
}: TooltipButtonProps) => {
    const resolvedVariant = active ? 'secondary' : variant;

    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <Button
                    {...trigger}
                    variant={resolvedVariant}
                    size="icon"
                    className={cn('h-8 w-8 cursor-pointer', className)}
                    disabled={disabled}
                    pending={pending}
                    type={type}
                    // The button has no text, so the tooltip is its name.
                    aria-label={tooltipText}
                    onClick={onClick}
                    // Keeps the focus where it was on a press. The click still fires.
                    onMouseDown={preventFocusLoss ? (e: MouseEvent) => e.preventDefault() : undefined}
                >
                    {/* A pending Button draws its spinner, which takes the icon's place. */}
                    {!pending && <Icon className="h-4 w-4" />}
                </Button>
            </TooltipTrigger>
            <TooltipContent>{tooltipText}</TooltipContent>
        </Tooltip>
    );
};
