// The big picture and name at the top of one person's page, such as a user in Admin or a contact card. It shows the
// picture of a reference as usePerson says, or a card's own photo, and the name the page passes.

import type { Reference } from '@workspace/lib/types/owner';
import type { ReactNode } from 'react';
import { UserAvatar } from './user-avatar';

export type UserDetailHeroProps = {
    name: string;
    reference?: Reference;
    avatar?: string;
    email?: string;
    subtitle?: ReactNode;
    badges?: ReactNode;
    layout?: 'inline' | 'profile';
};

export function UserDetailHero({
    name,
    reference,
    avatar,
    email,
    subtitle,
    badges,
    layout = 'inline',
}: UserDetailHeroProps) {
    if (layout === 'profile') {
        return (
            <div className="flex flex-col items-center gap-4 w-50">
                <div className="h-40 w-40">
                    <UserAvatar
                        reference={reference}
                        name={name}
                        avatar={avatar}
                        email={email}
                        className="h-full w-full"
                    />
                </div>
                <div className="text-center">
                    <h2 className="eigen-heading">{name}</h2>
                    {subtitle && <p className="text-muted-foreground">{subtitle}</p>}
                </div>
                {badges && <div className="flex flex-wrap gap-2 justify-center">{badges}</div>}
            </div>
        );
    }

    return (
        <div className="flex items-center gap-4">
            <UserAvatar reference={reference} name={name} avatar={avatar} email={email} size="lg" />
            <div className="min-w-0 flex-1">
                <h2 className="eigen-heading truncate">{name}</h2>
                {subtitle && <p className="text-sm text-muted-foreground truncate">{subtitle}</p>}
            </div>
        </div>
    );
}
