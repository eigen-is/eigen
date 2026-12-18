// One of the small icon buttons at the end of a row in the rules panel, such as Move up or Delete, in the list of rules
// and in a drop-down's options alike. The row reveals them together on hover.

import { TooltipButton } from '@workspace/ui/components/layout/toolbar';

type RowButtonProps = Pick<React.ComponentProps<typeof TooltipButton>, 'icon' | 'tooltipText' | 'disabled' | 'onClick'>;

export function RowButton(props: RowButtonProps) {
    return <TooltipButton {...props} className="h-7 w-7" />;
}
