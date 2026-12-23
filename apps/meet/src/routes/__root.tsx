// Meet's root route. It draws no frame of its own: the start page has a sidebar and a call page has none, so each brings
// its own app shell.

import { createRootRouteWithContext, Outlet } from '@tanstack/react-router';
import type { RouterAppContext } from '@workspace/lib/types/auth';

export const Route = createRootRouteWithContext<RouterAppContext>()({
    component: Outlet,
});
