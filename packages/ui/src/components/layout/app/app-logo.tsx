// The wordmark in the top bar: "eigen" in the text color, then the app's name between a bar and a ket, such as
// "eigen|mail⟩". With an empty app name it is the bare "eigen", as on the public landing page.

import { Link } from '@tanstack/react-router';
import { getDriveAppUrl, getSpaceAppUrl } from '@workspace/lib/api';
import { useAuth, useIsGuest } from '@workspace/lib/auth';
import { Bar } from '../../braket/bar';
import { Ket } from '../../braket/ket';

export function AppLogo({ appName }: { appName: string }) {
    const { isAuthenticated } = useAuth();
    const isGuest = useIsGuest();
    // Drive for a guest, who has no Space. Signed out, or in Space itself, the link is the app's own root.
    const href = !isAuthenticated || appName === 'space' ? undefined : isGuest ? getDriveAppUrl() : getSpaceAppUrl();

    return (
        <div className="text-xl flex items-center select-none whitespace-nowrap">
            {href === undefined ? (
                <Link to="/" className="text-[var(--topbar-fg)] font-medium hover:opacity-75 transition-opacity">
                    eigen
                </Link>
            ) : (
                <a href={href} className="text-[var(--topbar-fg)] font-medium hover:opacity-75 transition-opacity">
                    eigen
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
