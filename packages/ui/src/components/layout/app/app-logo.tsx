// The wordmark in the top bar: "eigen", or the server's own name and logo, in the text color, then the app's name
// between a bar and a ket, such as "eigen|mail⟩". With an empty app name it is the bare "eigen", as on the public
// landing page, and a page about Eigen itself says eigen on every server. On a narrow phone it is "|mail⟩" while the
// bar also shows the people in the open document, which leave no room for the rest.

import { Link } from '@tanstack/react-router';
import { getDriveAppUrl, getSpaceAppUrl } from '@workspace/lib/api';
import { useAuth, useIsGuest } from '@workspace/lib/auth';
import { cn } from '@workspace/ui/lib/utils';
import { Bar } from '../../braket/bar';
import { BrandName } from '../../braket/brand-name';
import { Ket } from '../../braket/ket';

type AppLogoProps = { appName: string; aboutEigen: boolean; besidePeople: boolean };

export function AppLogo({ appName, aboutEigen, besidePeople }: AppLogoProps) {
    const { isAuthenticated } = useAuth();
    const isGuest = useIsGuest();
    // Drive for a guest, who has no Space. Signed out, or in Space itself, the link is the app's own root.
    const href = !isAuthenticated || appName === 'space' ? undefined : isGuest ? getDriveAppUrl() : getSpaceAppUrl();

    const eigenClass = cn(
        'text-[var(--topbar-fg)] font-medium hover:opacity-75 transition-opacity',
        besidePeople && 'max-[24rem]:hidden',
    );

    const brand = aboutEigen ? 'eigen' : <BrandName />;

    return (
        <div className="text-xl flex items-center select-none whitespace-nowrap">
            {href === undefined ? (
                <Link to="/" className={eigenClass}>
                    {brand}
                </Link>
            ) : (
                <a href={href} className={eigenClass}>
                    {brand}
                </a>
            )}
            {appName && (
                <span style={{ color: 'var(--topbar-bracket)' }}>
                    <Bar />
                    <a href={`/${appName}`} className="hover:opacity-75 transition-opacity">
                        {appName}
                    </a>
                    <Ket />
                </span>
            )}
        </div>
    );
}
