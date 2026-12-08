// The code a failed SSO sign-in came back with, such as to a login page or Space's Integrations page, for the page to
// show in fixed words. It is read once, and the code and its description leave the URL in one replace, so a reload
// doesn't show it again. The description is free text anyone can put in a link, so no page shows it.

import type { RouterHistory } from '@tanstack/react-router';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useState } from 'react';

const SSO_ERROR_PARAMS = new Set(['error', 'error_description']);

export function useReturnedSsoError(): { error: string | undefined; clearError: () => void } {
    const history: RouterHistory = useRouter().history;
    const [error, setError] = useState(() => new URLSearchParams(history.location.search).get('error') || undefined);

    // The other params stay as they were written, since writing them again could change how the router reads them.
    useEffect(() => {
        const { pathname, search, hash, state } = history.location;
        const params = search.slice(1).split('&');
        const kept = params.filter((param) => !SSO_ERROR_PARAMS.has(param.split('=')[0] ?? ''));
        if (kept.length === params.length) return;
        history.replace(`${pathname}${kept.length > 0 ? `?${kept.join('&')}` : ''}${hash}`, state);
    }, [history]);

    return { error, clearError: () => setError(undefined) };
}
