// Meet's signed-in area, which holds the start page. A guest account has no calendar and makes no meetings, so it goes on
// to Drive. A call page is outside it, open to guests and visitors.

import { createFileRoute } from '@tanstack/react-router';
import { createAuthRouteOptions } from '@workspace/ui/components/layout/pages';

export const Route = createFileRoute('/_auth')(createAuthRouteOptions({ redirectGuests: true }));
