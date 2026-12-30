// Space's nav. The account's own pages come first, such as Personal info and Preferences, then Security. That section
// waits until the account's logins say whether it has a password, as only an account with one gets the password pages,
// and it leaves out Signed-in browsers on a demo server, which refuses it. Mail's settings follow for a user with a
// mailbox here, their own or a team's, then Admin for an admin, and Drive's storage bar.

import { useIsAdmin } from '@workspace/lib/admin';
import { getAdminAppUrl } from '@workspace/lib/api';
import { useHasPassword } from '@workspace/lib/auth';
import { useDemoMode, useHasMailAccount } from '@workspace/lib/public';
import { StorageUsage } from '@workspace/ui/components/home';
import { SidebarBody, SidebarItem, SidebarSection } from '@workspace/ui/components/layout/sidebar';
import {
    AppWindow,
    BookUser,
    KeySquare,
    LockKeyholeIcon,
    Mail,
    MonitorSmartphone,
    Shield,
    SlidersHorizontal,
    UserRound,
} from 'lucide-react';

type SpaceSidebarProps = {
    condensed?: boolean;
};

export function SpaceSidebar({ condensed = false }: SpaceSidebarProps) {
    const isAdmin = useIsAdmin();
    const hasMailAccount = useHasMailAccount();
    const { data: hasPassword } = useHasPassword();
    const demoMode = useDemoMode();
    const showSecurity = hasPassword !== undefined && (hasPassword || !demoMode);

    return (
        <SidebarBody>
            <SidebarSection condensed={condensed}>
                <SidebarItem
                    icon={<UserRound className="h-4 w-4" />}
                    label="Home"
                    condensed={condensed}
                    to="/"
                    params={{}}
                    exact
                />
                <SidebarItem
                    icon={<BookUser className="h-4 w-4" />}
                    label="Personal info"
                    condensed={condensed}
                    to="/user"
                    params={{}}
                />
                <SidebarItem
                    icon={<SlidersHorizontal className="h-4 w-4" />}
                    label="Preferences"
                    condensed={condensed}
                    to="/preferences"
                    params={{}}
                />
                <SidebarItem
                    icon={<MonitorSmartphone className="h-4 w-4" />}
                    label="Integrations"
                    condensed={condensed}
                    to="/services"
                    params={{}}
                />
            </SidebarSection>

            {showSecurity && (
                <SidebarSection condensed={condensed} title={condensed ? undefined : 'Security'}>
                    {hasPassword && (
                        <>
                            <SidebarItem
                                icon={<LockKeyholeIcon className="h-4 w-4" />}
                                label="Change password"
                                condensed={condensed}
                                to="/security/password"
                                params={{}}
                            />
                            <SidebarItem
                                icon={<KeySquare className="h-4 w-4" />}
                                label="Two-factor authentication"
                                condensed={condensed}
                                to="/security/2fa"
                                params={{}}
                            />
                        </>
                    )}
                    {!demoMode && (
                        <SidebarItem
                            icon={<AppWindow className="h-4 w-4" />}
                            label="Signed-in browsers"
                            condensed={condensed}
                            to="/security/browsers"
                            params={{}}
                        />
                    )}
                </SidebarSection>
            )}

            {hasMailAccount && (
                <SidebarSection condensed={condensed} title={condensed ? undefined : 'App settings'}>
                    <SidebarItem
                        icon={<Mail className="h-4 w-4" />}
                        label="Mail"
                        condensed={condensed}
                        to="/email"
                        params={{}}
                    />
                </SidebarSection>
            )}

            {isAdmin && (
                <SidebarSection condensed={condensed}>
                    <SidebarItem
                        icon={<Shield className="h-4 w-4" />}
                        label="Admin"
                        condensed={condensed}
                        href={getAdminAppUrl()}
                    />
                </SidebarSection>
            )}

            <StorageUsage budget="drive" className="mt-auto" condensed={condensed} />
        </SidebarBody>
    );
}
