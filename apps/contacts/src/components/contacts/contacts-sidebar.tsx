// Contacts' sidebar: all the user's contacts and each team's members, and the user's labels,
// with the button that creates a contact.

import { useLabels } from '@workspace/lib/contacts';
import { useMyTeams } from '@workspace/lib/home';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { StorageUsage } from '@workspace/ui/components/home';
import { LabelManager } from '@workspace/ui/components/labels';
import { SidebarBody, SidebarItem, SidebarSection } from '@workspace/ui/components/layout/sidebar';
import { UserAvatar } from '@workspace/ui/components/user';
import { UsersRound } from 'lucide-react';
import { CreateContactButton } from './create-contact-button';

type ContactsSidebarProps = {
    condensed?: boolean;
    onAssignLabel: (contactIds: string[], labelId: string) => void;
};

export function ContactsSidebar({ condensed = false, onAssignLabel }: ContactsSidebarProps) {
    const { data: labels, error } = useLabels();
    const { data: myTeams = [] } = useMyTeams();

    return (
        <SidebarBody>
            <CreateContactButton condensed={condensed} />

            <div className="app-gutter-bleed overflow-auto flex-1">
                <SidebarSection condensed={condensed}>
                    <SidebarItem
                        icon={<UsersRound className="h-4 w-4" />}
                        label="My contacts"
                        to="/$filterType/$filterId"
                        params={{ filterType: 'book', filterId: 'all' }}
                        condensed={condensed}
                    />
                    {myTeams.map((team) => (
                        <SidebarItem
                            key={team.id}
                            icon={<UserAvatar reference={teamOwnerId(team.id)} className="h-4 w-4" />}
                            label={team.name}
                            to="/$filterType/$filterId"
                            params={{ filterType: 'team', filterId: team.id }}
                            condensed={condensed}
                        />
                    ))}
                </SidebarSection>

                {labels ? (
                    <LabelManager labels={labels} condensed={condensed} onItemDrop={onAssignLabel} />
                ) : (
                    <SidebarSection
                        condensed={condensed}
                        title="Labels"
                        loading={!error}
                        error={error ? 'Could not load labels.' : undefined}
                    />
                )}
            </div>

            <StorageUsage budget="homeData" className="mt-auto" condensed={condensed} onlyWhenNearlyFull />
        </SidebarBody>
    );
}
