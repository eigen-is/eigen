// Meet's root route. It draws no frame of its own, since a call window has none: the start page and the login bring the
// app shell themselves.

import { createRootRouteWithContext, Outlet } from '@tanstack/react-router';
import type { RouterAppContext } from '@workspace/lib/types/auth';

export const Route = createRootRouteWithContext<RouterAppContext>()({
    component: Outlet,
});
