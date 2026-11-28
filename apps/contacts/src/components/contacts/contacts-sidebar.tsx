// Contacts' sidebar: all the user's contacts and each team's members, and the user's labels,
// with the button that creates a contact.

import { Link } from '@tanstack/react-router';
import { useLabels } from '@workspace/lib/contacts';
import { useMyTeams } from '@workspace/lib/home';
import type { Label } from '@workspace/lib/types/label';
import { parseReference, teamOwnerId } from '@workspace/lib/types/owner';
import { StorageUsage } from '@workspace/ui/components/home';
import { LabelManager } from '@workspace/ui/components/labels';
import { SidebarBody, SidebarItem, SidebarSection } from '@workspace/ui/components/layout/sidebar';
import { SidebarPrimaryButton } from '@workspace/ui/components/layout/sidebar/sidebar-primary-button';
import { UserAvatar } from '@workspace/ui/components/user';
import { UserRoundPlus, UsersRound } from 'lucide-react';

type ContactsSidebarProps = {
    condensed?: boolean;
    onAssignLabel?: (contactIds: string[], labelId: string) => void;
};

export function ContactsSidebar({ condensed = false, onAssignLabel }: ContactsSidebarProps) {
    const { data: labels = [], isLoading: loading, error } = useLabels();
    const { data: myTeams = [] } = useMyTeams();

    const getLabelPath = (label: Label) => `/label/${label.id.toLowerCase()}`;

    return (
        <SidebarBody>
            <SidebarPrimaryButton
                icon={UserRoundPlus}
                label="Create contact"
                condensed={condensed}
                renderTrigger={(content) => <Link to="/new">{content}</Link>}
            />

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
                            icon={
                                <UserAvatar reference={parseReference(teamOwnerId(team.id))?.ref} className="h-4 w-4" />
                            }
                            label={team.name}
                            to="/$filterType/$filterId"
                            params={{ filterType: 'team', filterId: team.id }}
                            condensed={condensed}
                        />
                    ))}
                </SidebarSection>

                {loading ? (
                    <SidebarSection condensed={condensed} loading />
                ) : error ? (
                    <SidebarSection condensed={condensed} error="An error occurred while loading labels." />
                ) : (
                    <LabelManager
                        labels={labels}
                        getLabelPath={getLabelPath}
                        condensed={condensed}
                        dropAcceptTypes={onAssignLabel ? ['contact'] : undefined}
                        onItemDrop={onAssignLabel}
                    />
                )}
            </div>

            <StorageUsage className="mt-auto" condensed={condensed} />
        </SidebarBody>
    );
}
