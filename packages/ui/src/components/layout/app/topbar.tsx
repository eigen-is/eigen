// The bar across the top of every app: the app switcher and the app's logo on the left, the command palette in the
// middle, and the people in the open document, the notification bell and the account menu on the right. The account
// menu links to Space's pages, picks the theme and signs out; a guest gets a shorter one. A visitor who is signed out
// gets the logo, the open document's name and a quiet login icon instead, which comes back to the page after the login,
// or goes to the demo on a demo server.

import { useLocation, useRouter } from '@tanstack/react-router';
import { useIsAdmin } from '@workspace/lib/admin';
import {
    getAdminAppUrl,
    getDemoEnterUrl,
    getSpaceAppUrl,
    getSpacePasswordUrl,
    getSpaceProfileUrl,
    getSupportUrl,
} from '@workspace/lib/api';
import { useAuth, useIsGuest, useMyReference } from '@workspace/lib/auth';
import { useUnreadNotificationCount } from '@workspace/lib/notification';
import { useBrandName, useDemoMode, useEnabledApps } from '@workspace/lib/public';
import { useTheme } from '@workspace/lib/space';
import { THEMES } from '@workspace/lib/types/settings';
import { cn } from '@workspace/ui/lib/utils';
import { Grip, LifeBuoy, LogIn, LogOut, Palette, Settings, Shield, UserRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { EigenLogo } from '../../braket/eigen-logo';
import { Button } from '../../button';
import { PeopleRow } from '../../collab/people-row';
import { ConfirmDialog } from '../../confirm-dialog';
import {
    ChoiceMenuSub,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '../../dropdown-menu';
import {
    NavigationMenu,
    NavigationMenuContent,
    NavigationMenuItem,
    NavigationMenuLink,
    NavigationMenuList,
    NavigationMenuTrigger,
} from '../../navigation-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../tooltip';
import { UserAvatar } from '../../user/user-avatar';
import { UserItem } from '../../user/user-item';
import { loginLocation } from '../pages/auth-route';
import { AboutDialog } from './about-dialog';
import { AppLogo } from './app-logo';
import { CommandPaletteTrigger } from './command-palette/command-palette-trigger';
import { useLayout } from './layout-context';
import { NotificationBell } from './notification-bell';

type NavigateFunction = (opts: { to: string }) => unknown;

type TopbarProps = {
    rootRoute: {
        useNavigate: () => NavigateFunction;
    };
    aboutEigen?: boolean;
};

const GUEST_APPS = new Set(['Drive', 'Docs', 'Stickies', 'Slides', 'Vector', 'Sheets', 'Chat']);

function AppSwitcher({ isGuest }: { isGuest: boolean }) {
    const { appName } = useLayout();
    const isAdmin = useIsAdmin();
    const appList = useEnabledApps().filter((app) => !isGuest || GUEST_APPS.has(app.name));

    return (
        <NavigationMenu aria-label="Apps" className="mr-1">
            <NavigationMenuList>
                <NavigationMenuItem>
                    <NavigationMenuTrigger asChild>
                        <Button
                            variant="ghost"
                            size="icon"
                            aria-label="Switch app"
                            className="h-8 w-8 text-[var(--topbar-icon)] hover:bg-[var(--topbar-icon-hover-bg)] hover:text-[var(--topbar-icon-hover-fg)]"
                        >
                            <Grip className="h-5 w-5" />
                        </Button>
                    </NavigationMenuTrigger>
                    <NavigationMenuContent className="min-w-56 p-3">
                        <div className="grid grid-cols-3 w-full gap-2">
                            {appList.map((app) => {
                                const isActive = app.name.toLowerCase() === appName.toLowerCase();
                                const Icon = app.icon;
                                return (
                                    <NavigationMenuLink
                                        key={app.name}
                                        href={app.href}
                                        active={isActive}
                                        className={cn(
                                            'px-3 py-3 border rounded-md flex flex-col items-center gap-1.5 w-full text-sm',
                                            isActive && 'bg-muted font-medium',
                                        )}
                                    >
                                        <Icon className="size-4.5" style={{ color: app.color }} />
                                        {app.name}
                                    </NavigationMenuLink>
                                );
                            })}
                        </div>

                        <div className="border-t pt-3 mt-3">
                            {isAdmin && !isGuest && (
                                <NavigationMenuLink href={getAdminAppUrl()}>
                                    <Shield className="size-4.5" />
                                    Admin
                                </NavigationMenuLink>
                            )}
                            <NavigationMenuLink href={getSupportUrl()}>
                                <LifeBuoy className="size-4.5" />
                                Support
                            </NavigationMenuLink>
                        </div>
                    </NavigationMenuContent>
                </NavigationMenuItem>
            </NavigationMenuList>
        </NavigationMenu>
    );
}

function AccountMenu({ rootRoute, isGuest }: TopbarProps & { isGuest: boolean }) {
    const router = useRouter();
    const navigate = rootRoute.useNavigate();
    const auth = useAuth();
    const myReference = useMyReference();
    const { theme, setTheme } = useTheme();
    const [logoutDialogOpen, setLogoutDialogOpen] = useState(false);
    const [aboutOpen, setAboutOpen] = useState(false);

    if (!auth.isAuthenticated) return null;

    const handleLogout = () => {
        auth.logout().then(() => {
            router.invalidate().finally(() => {
                navigate({ to: '/' });
                setLogoutDialogOpen(false);
            });
        });
    };

    return (
        <>
            <ConfirmDialog
                open={logoutDialogOpen}
                onOpenChange={setLogoutDialogOpen}
                title="Sign out?"
                description="Signing out will end your current session. You will need to sign in again to continue."
                cancelText="Go back"
                confirmText="Sign out"
                onConfirm={handleLogout}
            />
            <AboutDialog open={aboutOpen} onOpenChange={setAboutOpen} />
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button variant="ghost" className="relative h-8 w-8 rounded-full overflow-hidden p-0">
                        <UserAvatar reference={myReference} size="sm" />
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="w-56" align="end" forceMount>
                    <DropdownMenuLabel className="font-normal">
                        <UserItem reference={myReference} name={auth.user?.name} className="p-0" />
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    {!isGuest && (
                        <>
                            <DropdownMenuItem asChild>
                                <a href={getSpaceProfileUrl()}>
                                    <UserRound />
                                    Profile
                                </a>
                            </DropdownMenuItem>
                            <DropdownMenuItem asChild>
                                <a href={getSpacePasswordUrl()}>
                                    <Settings />
                                    Settings
                                </a>
                            </DropdownMenuItem>
                            <ChoiceMenuSub
                                trigger={
                                    <>
                                        <Palette />
                                        Theme
                                    </>
                                }
                                value={theme}
                                options={THEMES}
                                onChange={setTheme}
                            />
                            <DropdownMenuSeparator />
                        </>
                    )}
                    <DropdownMenuItem asChild>
                        <a href={getSupportUrl()}>
                            <LifeBuoy />
                            Support
                        </a>
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setAboutOpen(true)}>
                        <EigenLogo />
                        About Eigen
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => setLogoutDialogOpen(true)}>
                        <LogOut />
                        Sign out
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        </>
    );
}

// Space's login page, since a site page such as the index app's has no /login of its own.
function LoginButton() {
    const demoMode = useDemoMode();
    const location = useLocation();
    const loginUrl = getSpaceAppUrl(`login?${new URLSearchParams(loginLocation(location).search)}`);

    const label = demoMode ? 'Enter demo' : 'Log in';

    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <Button
                    variant="ghost"
                    size="icon"
                    asChild
                    className="h-8 w-8 text-[var(--topbar-icon)] hover:bg-[var(--topbar-icon-hover-bg)] hover:text-[var(--topbar-icon-hover-fg)]"
                >
                    <a href={demoMode ? getDemoEnterUrl() : loginUrl} aria-label={label}>
                        <LogIn className="h-4 w-4" />
                    </a>
                </Button>
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
        </Tooltip>
    );
}

export function Topbar({ rootRoute, aboutEigen = false }: TopbarProps) {
    const { appName, documentTitle, documentPeople, isMobile } = useLayout();
    const auth = useAuth();
    const isGuest = useIsGuest();
    const serverName = useBrandName();
    const brand = aboutEigen ? 'eigen' : serverName;
    const { data: unreadCount = 0 } = useUnreadNotificationCount(auth.user?.id ?? '');

    useEffect(() => {
        const name = appName ? `${brand}|${appName}⟩` : brand;
        const base = documentTitle ? `${documentTitle} — ${name}` : name;
        document.title = unreadCount > 0 ? `(${unreadCount}) ${base}` : base;
    }, [appName, brand, documentTitle, unreadCount]);

    return (
        <header className="app-topbar">
            {/* 1fr·auto·1fr grid keeps the title / command palette at the bar's true
                center, independent of the left (logo) and right (actions) block widths */}
            <div className="grid h-full items-center" style={{ gridTemplateColumns: '1fr auto 1fr' }}>
                {/* The left block keeps the sidebar's edge even where no sidebar shows, such as in an editor, so the
                    logo stands in one place across every page */}
                <div className={cn('flex items-center app-gutter-x', !isMobile && 'app-gutter-sidebar')}>
                    {auth.isAuthenticated ? (
                        <AppSwitcher isGuest={isGuest} />
                    ) : (
                        <div className="mr-1 flex h-8 w-8 items-center justify-center text-[var(--topbar-icon)]">
                            <EigenLogo className="h-5 w-5" />
                        </div>
                    )}
                    <AppLogo
                        appName={appName.toLowerCase()}
                        aboutEigen={aboutEigen}
                        besidePeople={!!documentPeople?.people.length}
                    />
                </div>

                <div className="flex justify-center min-w-0">
                    {!isMobile && auth.isAuthenticated && <CommandPaletteTrigger documentTitle={documentTitle} />}
                    {!auth.isAuthenticated && documentTitle && (
                        <span className="truncate text-sm text-[var(--topbar-pill-fg)]">{documentTitle}</span>
                    )}
                </div>

                <div className="flex items-center justify-end gap-1 app-gutter-x">
                    {isMobile && auth.isAuthenticated && <CommandPaletteTrigger />}
                    <PeopleRow />
                    <NotificationBell />
                    <AccountMenu rootRoute={rootRoute} isGuest={isGuest} />
                    {!auth.isAuthenticated && !auth.isLoading && <LoginButton />}
                </div>
            </div>
        </header>
    );
}
