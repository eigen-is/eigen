// The small round picture of a person in a comment's member lists and on a card, with their name as its tooltip, such
// as the assignee chip and the rows of the assignee picker. It shows a stored reference as usePerson does, so an
// address left in older data has the picture drawn from it and never takes today's holder's face.

import { usePerson } from '@workspace/lib/public';
import type { Reference } from '@workspace/lib/types/owner';
import { Avatar, AvatarFallback, AvatarImage } from '@workspace/ui/components/avatar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@workspace/ui/components/tooltip';
import { cn } from '@workspace/ui/lib/utils';

// Not UserAvatar, which shows an empty circle until the picture has loaded: at 16px an initial reads better.
export function MemberAvatar({ reference, className }: { reference: Reference; className?: string }) {
    const { displayName, avatarSrc } = usePerson(reference);
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <Avatar className={cn('h-4 w-4', className)}>
                    <AvatarImage src={avatarSrc} alt={displayName} />
                    <AvatarFallback className="text-[9px]">{displayName.charAt(0).toUpperCase()}</AvatarFallback>
                </Avatar>
            </TooltipTrigger>
            <TooltipContent>{displayName}</TooltipContent>
        </Tooltip>
    );
}
